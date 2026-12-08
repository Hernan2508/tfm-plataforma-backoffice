"""Structured read parity, large facets, strict bodies and writer/read snapshots."""

import csv
import io
import json
import time
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from unittest.mock import patch
from uuid import uuid4

from django.conf import settings
from django.db import close_old_connections, connection
from django.test import Client, SimpleTestCase, TransactionTestCase, override_settings
from jsonschema import Draft202012Validator, FormatChecker
from openpyxl import Workbook

from access import clock
from access.contracts import contract
from access.errors import AccessError
from access.models import AuditEvent, Grant, LoginSession, Master, Scope, User
from access.read_query_input import load_read_body
from maestras import draft_services
from maestras.models import (
    DraftRow,
    ImportPreview,
    ImportRow,
    Maestra,
    MasterEvent,
    SourceFile,
    Version,
    VersionRow,
)
from maestras.read_query_database import database_filter
from maestras.read_query_rules import parse_query, value_key
from maestras.read_query_services import execute_read
from maestras.source_storage import store_original
from tests import test_maestras as fixtures


def structured_read_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_structured_reads.StructuredReadTests",
            "tests.test_master_column_filters.MasterColumnFilterTests.test_draft_and_version_filter_and_before_pagination_and_keep_q",
            "tests.test_master_column_filters.MasterColumnFilterTests.test_staging_filters_combine_with_issue_and_do_not_change_staging",
        ]
    )


def repaired_read_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_structured_reads.StructuredReadTests.test_native_sha_parity_all_contexts_dto_filters_and_no_domain_events",
            "tests.test_structured_reads.StructuredReadTests.test_negative_bodies_context_permissions_cursor_binding_expiry_and_revision",
            "tests.test_structured_reads.StructuredReadTests.test_null_empty_spaces_exact_keys_and_textual_stable_sort",
        ]
    )


class ReadInputTests(SimpleTestCase):
    def test_bounded_parser_duplicate_keys_depth_unicode_and_no_legacy_changes(self):
        self.assertEqual(load_read_body(b'{"q":"[\\"x]"}'), {"q": '["x]'})
        for raw in (
            b'{"q":"a","q":"b"}',
            b"[" * 9 + b"]" * 9,
            b'{"q":"\\ud800"}',
            b'{"q":"\\u0000"}',
            b"\xff",
            b"{broken",
        ):
            with self.subTest(raw=raw), self.assertRaises(AccessError):
                load_read_body(raw)
        with patch(
            "access.read_query_input.json.loads", side_effect=AssertionError("Reached parser")
        ):
            with self.assertRaises(AccessError):
                load_read_body(b" " * 8193)
        with patch("access.read_query_input.json.loads", side_effect=RecursionError):
            with self.assertRaises(AccessError):
                load_read_body(b"{}")

    def test_limits_exact_variants_duplicate_overlap_and_same_column_legacy(self):
        field = str(uuid4())
        fields = [{"id": field, "retired": False}]
        base = {"expected_revision": 0, "column_filters_v2": {"version": 2, "columns": {}}}
        for rule in (
            {"mode": "all", "exclude_keys": ["a" * 64] * 2},
            {
                "mode": "search",
                "search": "x",
                "include_keys": ["a" * 64],
                "exclude_keys": ["a" * 64],
            },
            {"mode": "values", "keys": [f"{i:064x}" for i in range(201)]},
            {"mode": "search", "search": "x" * 151, "include_keys": [], "exclude_keys": []},
            {"mode": "all", "exclude_keys": [], "extra": True},
            {"mode": [], "exclude_keys": []},
            {"mode": "values", "keys": [[]]},
        ):
            with self.subTest(rule=rule), self.assertRaises(AccessError):
                parse_query(
                    {**base, "column_filters_v2": {"version": 2, "columns": {field: rule}}},
                    fields,
                    "draft",
                )
        same = {
            **base,
            "column_filters": {field: ""},
            "column_filters_v2": {"version": 2, "columns": {field: {"mode": "values", "keys": []}}},
        }
        with self.assertRaises(AccessError):
            parse_query(same, fields, "draft")
        with self.assertRaises(AccessError):
            parse_query({"expected_revision": 0, "q": "\ud800"}, fields, "draft")
        many = [{"id": str(uuid4()), "retired": False} for _ in range(21)]
        with self.assertRaises(AccessError):
            parse_query(
                {
                    "expected_revision": 0,
                    "column_filters_v2": {
                        "version": 2,
                        "columns": {f["id"]: {"mode": "all", "exclude_keys": []} for f in many},
                    },
                },
                many,
                "draft",
            )


@override_settings(ALLOWED_HOSTS=["testserver"])
class StructuredReadTests(TransactionTestCase):
    def setUp(self):
        fixtures.MasterTests.setUp(self)
        self.extra = self.fields[2]["id"]
        self.texts = [f"v{i:04d}" for i in range(1000)] + [
            "",
            " ",
            "001",
            "1",
            "Á",
            "á",
            "A",
            "a",
            "x%_[]",
        ]
        self.rows = [
            {
                self.fields[0]["id"]: f"BACK-{index:04d}",
                self.fields[1]["id"]: "202610",
                self.extra: text,
            }
            for index, text in enumerate(self.texts)
        ]
        DraftRow.objects.bulk_create(
            [
                DraftRow(draft=self.draft, values=values, key_hash=f"{index:064x}")
                for index, values in enumerate(self.rows)
            ]
        )
        self.version = Version.objects.create(
            master=self.master,
            period="2026-10",
            schema=self.draft.schema,
            version_number=1,
            source_draft=self.draft,
            source_revision=self.draft.revision,
            row_count=len(self.rows),
            published_by=self.user,
            reason="Synthetic read snapshot",
            request_id=uuid4(),
            request_fingerprint="a" * 64,
        )
        VersionRow.objects.bulk_create(
            [
                VersionRow(version=self.version, values=values, key_hash=f"{index:064x}")
                for index, values in enumerate(self.rows)
            ]
        )
        self.preview = ImportPreview.objects.create(
            draft=self.draft,
            schema=self.draft.schema,
            draft_revision=self.draft.revision,
            created_by=self.user,
        )
        ImportRow.objects.bulk_create(
            [
                ImportRow(
                    preview=self.preview,
                    source_row=index + 2,
                    values=values,
                    key_hash=f"{index:064x}",
                    diagnostics=[
                        {
                            "code": "synthetic_error",
                            "severity": "error",
                            "row_ids": [],
                            "field_ids": [],
                            "count": 1,
                        }
                    ]
                    if index % 2 == 0
                    else [],
                )
                for index, values in enumerate(self.rows)
            ]
        )
        ImportRow.objects.create(
            preview=self.preview,
            source_row=4000,
            values={self.extra: "retired"},
            key_hash="f" * 64,
            retired=True,
        )
        self.source = self.make_source(self.rows)
        self.urls = {
            "draft": self.prefix,
            "import": self.prefix + f"/imports/{self.preview.pk}",
            "version": f"/api/v1/masters/{self.master.pk}/versions/{self.version.pk}",
            "source": f"/api/v1/masters/{self.master.pk}/sources/{self.source.pk}",
        }

    def make_source(self, rows, *, content=None, format="csv"):
        if content is None:
            stream = io.StringIO(newline="")
            writer = csv.writer(stream)
            writer.writerow([field["source_name"] for field in self.fields])
            for values in rows:
                writer.writerow([values.get(field["id"]) for field in self.fields])
            content = stream.getvalue().encode("utf-8")
        path, sha = store_original(content, format)
        return SourceFile.objects.create(
            master=self.master,
            name="Synthetic original",
            period="2026-10",
            original_period="202610",
            format=format,
            original_path=path,
            sha256=sha,
            schema=self.draft.schema,
            row_count=len(rows),
            period_override="2026-11",
        )

    def body(self, kind, **extra):
        return {**({"expected_revision": 0} if kind in {"draft", "import"} else {}), **extra}

    def request(self, kind, body, *, facets=False, client=None, raw=None, suffix=""):
        client = client or self.client
        url = self.urls[kind] + ("/column-values" if facets else "/rows/query") + suffix
        return client.post(
            url,
            raw if raw is not None else json.dumps(body),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies[settings.CSRF_COOKIE_NAME].value,
        )

    def validate(self, schema, payload):
        doc = contract()
        Draft202012Validator(
            {"$ref": "#/components/schemas/" + schema, "components": doc["components"]},
            format_checker=FormatChecker(),
        ).validate(payload)

    def test_native_sha_parity_all_contexts_dto_filters_and_no_domain_events(self):
        extensions = []
        with connection.cursor() as cursor:
            cursor.execute("SELECT extname FROM pg_extension ORDER BY extname")
            extensions = cursor.fetchall()
            for value in (None, "", " ", "001", "Á😀", "x%_[]"):
                payload = f"tfm-filter-v2|{self.master.pk}|{self.extra}|" + (
                    "null" if value is None else "text|" + value
                )
                cursor.execute("SELECT encode(sha256(convert_to(%s,'UTF8')),'hex')", [payload])
                self.assertEqual(cursor.fetchone()[0], value_key(self.master.pk, self.extra, value))
        before = (
            MasterEvent.objects.count(),
            AuditEvent.objects.count(),
            DraftRow.objects.count(),
            self.source.sha256,
        )
        for kind in self.urls:
            response = self.request(
                kind,
                self.body(
                    kind,
                    column_filters={self.extra: "V09"},
                    page_size=10,
                    sort={"field_id": self.extra, "direction": "desc", "nulls": "last"},
                ),
            )
            self.assertEqual(response.status_code, 200, response.content)
            data = response.json()
            self.validate(f"Master{kind.title()}RowsQueryResult", data)
            self.assertEqual(
                (data["count"], data["total_count"], data["next_page"]), (100, len(self.rows), 2)
            )
            self.assertEqual(data["results"][0]["values"][self.extra], "v0999")
            if kind == "source":
                self.assertEqual(data["source_id"], str(self.source.pk))
                self.assertEqual(data["results"][0]["values"][self.fields[1]["id"]], "202610")
                self.assertIn("schema", data)
        for kind in self.urls:
            huge = self.request(kind, self.body(kind, page=int("9" * 600)))
            self.assertEqual(huge.status_code, 200)
            self.assertEqual(huge.json()["results"], [])
        error = self.request("import", self.body("import", issue="error", q="V09"))
        self.assertEqual(error.json()["count"], 50)
        self.assertEqual(
            (
                MasterEvent.objects.count(),
                AuditEvent.objects.count(),
                DraftRow.objects.count(),
                self.source.sha256,
            ),
            before,
        )
        with connection.cursor() as cursor:
            cursor.execute("SELECT extname FROM pg_extension ORDER BY extname")
            self.assertEqual(cursor.fetchall(), extensions)

    def test_thousand_facets_complete_search_selection_exceptions_and_own_exclusion(self):
        for kind in ("draft", "source"):
            body = self.body(
                kind,
                field_id=self.extra,
                value_search="v",
                column_filters_v2={
                    "version": 2,
                    "columns": {self.extra: {"mode": "values", "keys": []}},
                },
            )
            values = []
            while True:
                response = self.request(kind, body, facets=True)
                self.assertEqual(response.status_code, 200, response.content)
                page = response.json()
                self.validate("MasterColumnValuesPage", page)
                self.assertEqual((page["distinct_count"], page["matched_row_count"]), (1000, 1000))
                self.assertLessEqual(len(page["values"]), 50)
                values.extend(row["value"] for row in page["values"])
                if not page["next_cursor"]:
                    break
                body["cursor"] = page["next_cursor"]
                # Changing only the selected column must not invalidate a values cursor.
                body["column_filters_v2"]["columns"][self.extra]["keys"] = [
                    value_key(self.master.pk, self.extra, "v0999")
                ]
            self.assertEqual(values, [f"v{i:04d}" for i in range(1000)])
            rule = {
                "mode": "search",
                "search": "v",
                "include_keys": [value_key(self.master.pk, self.extra, "")],
                "exclude_keys": [value_key(self.master.pk, self.extra, "v0001")],
            }
            response = self.request(
                kind,
                self.body(kind, column_filters_v2={"version": 2, "columns": {self.extra: rule}}),
            )
            self.assertEqual(response.status_code, 200, response.content)
            self.assertEqual(response.json()["count"], 1000)
            wrong_case = self.request(
                kind, self.body(kind, field_id=self.extra, value_search="V"), facets=True
            )
            self.assertEqual(wrong_case.json()["distinct_count"], 0)
            other_column = self.request(
                kind,
                self.body(
                    kind, field_id=self.extra, column_filters={self.fields[0]["id"]: "BACK-09"}
                ),
                facets=True,
            )
            self.assertEqual(other_column.json()["distinct_count"], 100)

    def test_null_empty_spaces_exact_keys_and_textual_stable_sort(self):
        for index, value in enumerate((None, "missing")):
            data = {self.fields[0]["id"]: f"NULL-{index}", self.fields[1]["id"]: "202610"}
            if value is None:
                data[self.extra] = None
            DraftRow.objects.create(draft=self.draft, values=data, key_hash=f"{2000 + index:064x}")
        for value, count in ((None, 2), ("", 1), (" ", 1), ("001", 1), ("1", 1)):
            keys = [value_key(self.master.pk, self.extra, value)]
            response = self.request(
                "draft",
                self.body(
                    "draft",
                    column_filters_v2={
                        "version": 2,
                        "columns": {self.extra: {"mode": "values", "keys": keys}},
                    },
                ),
            )
            self.assertEqual(response.status_code, 200, response.content)
            self.assertEqual(response.json()["count"], count)
        for kind in ("draft", "source"):
            result = self.request(
                kind,
                self.body(
                    kind, sort={"field_id": self.extra, "direction": "asc", "nulls": "first"}
                ),
            )
            expected = sorted(self.texts)[:48] if kind == "draft" else sorted(self.texts)[:50]
            actual = [row["values"][self.extra] for row in result.json()["results"]]
            self.assertEqual(actual, [None, None] + expected if kind == "draft" else expected)
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Datos"
        sheet.append([f["source_name"] for f in self.fields])
        sheet.append(["NULL-XLSX", "202610", None])
        output = io.BytesIO()
        workbook.save(output)
        source = self.make_source([{}], content=output.getvalue(), format="xlsx")
        self.urls["source"] = f"/api/v1/masters/{self.master.pk}/sources/{source.pk}"
        result = self.request(
            "source",
            {
                "column_filters_v2": {
                    "version": 2,
                    "columns": {
                        self.extra: {
                            "mode": "values",
                            "keys": [value_key(self.master.pk, self.extra, None)],
                        }
                    },
                }
            },
        )
        self.assertEqual(result.status_code, 200, result.content)
        self.assertEqual(result.json()["count"], 1)

    def test_long_values_preserved_and_response_budget_paginates_without_skipping(self):
        texts = [prefix + "😀" * 32766 for prefix in "ABCD"]
        rows = [
            {
                self.fields[0]["id"]: f"LONG-{index}",
                self.fields[1]["id"]: "202610",
                self.extra: text,
            }
            for index, text in enumerate(texts)
        ]
        DraftRow.objects.bulk_create(
            [
                DraftRow(draft=self.draft, values=values, key_hash=f"{3000 + index:064x}")
                for index, values in enumerate(rows)
            ]
        )
        source = self.make_source(rows)
        self.urls["source"] = f"/api/v1/masters/{self.master.pk}/sources/{source.pk}"
        for kind in ("draft", "source"):
            body = self.body(kind, field_id=self.extra, value_search="😀")
            returned = []
            while True:
                response = self.request(kind, body, facets=True)
                self.assertEqual(response.status_code, 200)
                self.assertLessEqual(len(response.content), 512 * 1024)
                page = response.json()
                returned.extend(row["value"] for row in page["values"])
                self.assertEqual(len(page["values"]), 1)
                if not page["next_cursor"]:
                    break
                body["cursor"] = page["next_cursor"]
            self.assertEqual(returned, texts)
            result = self.request(
                kind,
                self.body(
                    kind,
                    column_filters_v2={
                        "version": 2,
                        "columns": {
                            self.extra: {
                                "mode": "values",
                                "keys": [value_key(self.master.pk, self.extra, texts[2])],
                            }
                        },
                    },
                ),
            )
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.json()["results"][0]["values"][self.extra], texts[2])

    def test_negative_bodies_context_permissions_cursor_binding_expiry_and_revision(self):
        negatives = [
            {"expected_revision": 0, "extra": True},
            {"expected_revision": 0, "page_size": 101},
            {
                "expected_revision": 0,
                "column_filters": {self.extra: ""},
                "column_filters_v2": {
                    "version": 2,
                    "columns": {self.extra: {"mode": "all", "exclude_keys": []}},
                },
            },
            {
                "expected_revision": 0,
                "column_filters_v2": {
                    "version": 2,
                    "columns": {str(uuid4()): {"mode": "all", "exclude_keys": []}},
                },
            },
        ]
        for data in negatives:
            self.assertEqual(self.request("draft", data).status_code, 400)
        for raw in ('{"expected_revision":0,"expected_revision":0}', "[" * 9 + "]" * 9, " " * 8193):
            self.assertEqual(self.request("draft", {}, raw=raw).status_code, 400)
        self.assertEqual(self.request("draft", self.body("draft"), suffix="?q=x").status_code, 400)
        self.assertEqual(
            Client()
            .post(
                self.urls["draft"] + "/rows/query",
                '{"expected_revision":0}',
                content_type="application/json",
            )
            .status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                self.urls["draft"] + "/rows/query",
                '{"expected_revision":0}',
                content_type="application/json",
            ).status_code,
            403,
        )
        self.assertEqual(self.request("source", {"issue": "all"}).status_code, 400)
        facet = self.request("draft", self.body("draft", field_id=self.extra), facets=True).json()
        cursor = facet["next_cursor"]
        self.assertTrue(cursor)
        self.assertEqual(
            self.request(
                "draft", self.body("draft", field_id=self.extra, cursor="invalid"), facets=True
            ).status_code,
            400,
        )
        self.assertEqual(
            self.request(
                "draft",
                self.body("draft", field_id=self.extra, cursor=cursor, value_search="new"),
                facets=True,
            ).status_code,
            400,
        )
        with patch("django.core.signing.time.time", return_value=time.time() + 901):
            self.assertEqual(
                self.request(
                    "draft", self.body("draft", field_id=self.extra, cursor=cursor), facets=True
                ).status_code,
                409,
            )
        other = User.objects.create_user(
            "structured-other@tfm.test",
            scope=self.scope,
            status="active",
            display_name="Other synthetic",
        )
        Grant.objects.create(
            user=other,
            scope=self.scope,
            resource_id=self.master.pk,
            capability="masters.read",
            granted_by=self.user,
        )
        other_client = Client(enforce_csrf_checks=True)
        other_client.force_login(other)
        LoginSession.objects.create(
            key=other_client.session.session_key, user=other, epoch=other.session_epoch
        )
        other_client.get("/api/v1/auth/csrf")
        self.assertEqual(
            self.request(
                "draft",
                self.body("draft", field_id=self.extra, cursor=cursor),
                facets=True,
                client=other_client,
            ).status_code,
            400,
        )
        self.assertEqual(
            self.request(
                "source", {"field_id": self.extra, "cursor": cursor}, facets=True
            ).status_code,
            400,
        )
        retired = [{**field, "retired": field["id"] == self.extra} for field in self.fields]
        schema = self.draft.schema
        schema.fields = retired
        schema.save(update_fields=["fields"])
        self.assertEqual(
            self.request("draft", self.body("draft", field_id=self.extra), facets=True).status_code,
            400,
        )
        schema.fields = self.fields
        schema.save(update_fields=["fields"])
        self.draft.revision += 1
        self.draft.save(update_fields=["revision"])
        self.assertEqual(self.request("draft", self.body("draft")).status_code, 409)
        self.assertEqual(
            self.request(
                "draft",
                {"expected_revision": 1, "field_id": self.extra, "cursor": cursor},
                facets=True,
            ).status_code,
            409,
        )
        foreign_scope = Scope.objects.create(name="structured-foreign")
        foreign_resource = Master.objects.create(
            scope=foreign_scope, name="Synthetic foreign resource"
        )
        foreign_master = Maestra.objects.create(
            resource=foreign_resource, scope_id=foreign_scope.pk, kind="backs_agrupados"
        )
        foreign_source = SourceFile.objects.create(
            master=foreign_master,
            schema=self.source.schema,
            name="Synthetic foreign source",
            period="2026-10",
            format="csv",
            sha256=self.source.sha256,
            original_path=self.source.original_path,
            row_count=0,
        )
        previous_source_url = self.urls["source"]
        self.urls["source"] = f"/api/v1/masters/{self.master.pk}/sources/{foreign_source.pk}"
        with patch(
            "maestras.read_query_context.decode_source",
            side_effect=AssertionError("Foreign source decoded"),
        ):
            self.assertEqual(self.request("source", {}).status_code, 404)
        self.urls["source"] = previous_source_url
        Grant.objects.filter(user=self.user, capability="masters.import").update(
            revoked_at=clock.now()
        )
        self.assertEqual(self.request("import", self.body("import")).status_code, 404)
        self.assertEqual(self.request("version", {}).status_code, 200)
        Grant.objects.filter(user=self.user, capability="masters.read").update(
            revoked_at=clock.now()
        )
        self.assertEqual(self.request("source", {}).status_code, 404)

    def test_read_snapshot_blocks_writer_until_matching_rows_and_revision_are_returned(self):
        entered, release, writer_started = Event(), Event(), Event()
        old = self.draft.rows.order_by("pk").first()

        def paused(*args, **kwargs):
            entered.set()
            if not release.wait(timeout=15):
                raise AssertionError("Synthetic reader timeout")
            return database_filter(*args, **kwargs)

        def read():
            close_old_connections()
            try:
                with patch("maestras.read_query_services.database_filter", side_effect=paused):
                    return execute_read(
                        self.context,
                        self.master.pk,
                        "draft",
                        {"draft_id": self.draft.pk},
                        {"expected_revision": 0, "q": old.values[self.fields[0]["id"]]},
                    )
            finally:
                close_old_connections()

        def write():
            close_old_connections()
            try:
                writer_started.set()
                return draft_services.change_row(
                    self.context,
                    self.master.pk,
                    self.draft.pk,
                    {"expected_revision": 0, "values": {self.extra: "updated by writer"}},
                    row_id=str(old.row_id),
                )[0].revision
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            reading = pool.submit(read)
            self.assertTrue(entered.wait(timeout=15))
            writing = pool.submit(write)
            self.assertTrue(writer_started.wait(timeout=15))
            self.assertFalse(writing.done())
            release.set()
            result = reading.result(timeout=20)
            revision = writing.result(timeout=20)
        self.assertEqual(result["context"]["revision"], 0)
        self.assertEqual(result["results"][0]["values"][self.extra], old.values[self.extra])
        self.assertEqual(revision, 1)
        self.assertEqual(self.request("draft", {"expected_revision": 0}).status_code, 409)
