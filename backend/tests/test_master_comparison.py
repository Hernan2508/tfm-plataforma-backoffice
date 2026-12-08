"""Pinned, read-only comparisons with canonical keys and bounded diff pages."""

from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from threading import Event
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from django.db import close_old_connections
from django.test import SimpleTestCase, TransactionTestCase, override_settings
from jsonschema import Draft202012Validator, FormatChecker

from access import clock
from access.contracts import contract
from access.errors import AccessError
from access.models import Grant, Master, Scope
from maestras import comparison_queries as queries
from maestras import draft_services
from maestras.models import Draft, DraftRow, Maestra, SchemaSnapshot, Version, VersionRow
from maestras.validation import diagnose, fingerprint, key_hash
from tests import test_maestras as fixtures


class ComparisonQueryValidationTests(SimpleTestCase):
    def test_query_requires_draft_revision_and_rejects_sources_or_bad_paging(self):
        base = {
            "before_type": "version",
            "before_id": str(uuid4()),
            "after_type": "draft",
            "after_id": str(uuid4()),
            "after_revision": "0",
        }
        self.assertEqual(queries.request_options(base)["page_size"], 25)
        for changes in (
            {"after_revision": None},
            {"before_type": "source"},
            {"page_size": "101"},
            {"page": "0"},
            {"change": "unchanged"},
            {"before_revision": "1"},
        ):
            with self.assertRaises(AccessError):
                queries.request_options({**base, **changes})

    def test_schema_and_key_order_do_not_change_compatibility(self):
        fields = [
            {
                "id": str(uuid4()),
                "type": "string",
                "is_key": True,
                "source_name": name,
                "retired": False,
            }
            for name in ("KeyA", "KeyB")
        ]
        a = SimpleNamespace(schema=SimpleNamespace(fields=fields))
        b = SimpleNamespace(schema=SimpleNamespace(fields=list(reversed(fields))))
        _, keys, _, _ = queries.comparison_fields({"before": a, "after": b})
        self.assertEqual(keys, sorted(field["id"] for field in fields))


@override_settings(ALLOWED_HOSTS=["testserver"])
class MasterComparisonTests(TransactionTestCase):
    def setUp(self):
        fixtures.MasterTests.setUp(self)
        self.url = f"/api/v1/masters/{self.master.pk}/comparison"

    def version(self, rows, *, period="2026-10", schema=None):
        schema = schema or self.draft.schema
        records = []
        for key, value in rows:
            cells = {
                self.fields[0]["id"]: key,
                self.fields[1]["id"]: period.replace("-", ""),
                self.fields[2]["id"]: value,
            }
            records.append((uuid4(), cells))
        summary, _ = diagnose(schema.fields, records)
        draft = Draft.objects.create(
            master=self.master,
            period=period,
            schema=schema,
            revision=1,
            validated_revision=1,
            status="published",
            validation_summary=summary,
            created_by=self.user,
        )
        DraftRow.objects.bulk_create(
            [
                DraftRow(
                    draft=draft, row_id=pk, values=cells, key_hash=key_hash(schema.fields, cells)
                )
                for pk, cells in records
            ]
        )
        version = Version.objects.create(
            master=self.master,
            period=period,
            schema=schema,
            version_number=Version.objects.filter(master=self.master, period=period).count() + 1,
            source_draft=draft,
            source_revision=1,
            row_count=len(rows),
            published_by=self.user,
            reason="Synthetic comparison",
            request_id=uuid4(),
            request_fingerprint=fingerprint(str(uuid4())),
            validation_summary=summary,
        )
        VersionRow.objects.bulk_create(
            [
                VersionRow(
                    version=version,
                    row_id=pk,
                    values=cells,
                    key_hash=key_hash(schema.fields, cells),
                )
                for pk, cells in records
            ]
        )
        return version

    def editable(self, version):
        draft = Draft.objects.create(
            master=self.master,
            period=version.period,
            schema=version.schema,
            revision=3,
            validated_revision=3,
            validation_summary=version.validation_summary,
            created_by=self.user,
        )
        DraftRow.objects.bulk_create(
            [
                DraftRow(draft=draft, row_id=row.row_id, values=row.values, key_hash=row.key_hash)
                for row in version.rows.all()
            ]
        )
        return draft

    def params(self, a, b, **extra):
        result = {
            "before_type": "version",
            "before_id": str(a.pk),
            "after_type": "draft" if isinstance(b, Draft) else "version",
            "after_id": str(b.pk),
        }
        if isinstance(b, Draft):
            result["after_revision"] = str(b.revision)
        return {**result, **extra}

    def test_counts_changes_null_empty_pagination_and_shared_contract(self):
        a = self.version([(" A ", "old"), ("B", None), ("C", "same"), (" E ", "remove")])
        b = self.version([("A", "new"), ("B", ""), ("C", "same"), ("D", "added")])
        response = self.client.get(self.url, self.params(a, b, page_size=1))
        self.assertEqual(response.status_code, 200, response.content)
        data = response.json()
        schema = contract()["paths"]["/masters/{master_id}/comparison"]["get"]["responses"]["200"][
            "content"
        ]["application/json"]["schema"]
        Draft202012Validator(
            {**schema, "components": contract()["components"]}, format_checker=FormatChecker()
        ).validate(data)
        self.assertEqual(data["summary"], {"added": 1, "modified": 2, "removed": 1, "unchanged": 1})
        self.assertEqual(data["count"], 4)
        self.assertEqual(data["results"][0]["key_values"], {self.fields[0]["id"]: "A"})
        self.assertIsNone(data["before"]["revision"])
        next_page = self.client.get(data["next"]).json()
        self.assertEqual(next_page["summary"], data["summary"])
        self.assertNotEqual(next_page["results"][0]["key_hash"], data["results"][0]["key_hash"])
        modifications = self.client.get(self.url, self.params(a, b, change="modified")).json()
        changes = [cell for row in modifications["results"] for cell in row["changes"]]
        self.assertIn({"field_id": self.fields[2]["id"], "before": None, "after": ""}, changes)
        for kind in ("added", "removed"):
            value = self.client.get(self.url, self.params(a, b, change=kind)).json()
            self.assertEqual(value["count"], 1)
            self.assertEqual(value["results"][0]["change"], kind)
            self.assertEqual(
                value["results"][0]["key_values"],
                {self.fields[0]["id"]: "D" if kind == "added" else " E "},
            )

    def test_different_month_schema_order_and_corrupt_stored_hash_no_false_difference(self):
        a = self.version([("A", "same")])
        fields = list(reversed(deepcopy(self.fields)))
        other = SchemaSnapshot.objects.create(master=self.master, fields=fields)
        b = self.version([("A", "same")], period="2026-11", schema=other)
        b.rows.update(key_hash="f" * 64)
        response = self.client.get(self.url, self.params(a, b))
        self.assertEqual(response.status_code, 200, response.content)
        data = response.json()
        self.assertEqual(data["summary"]["unchanged"], 1)
        self.assertEqual(data["results"], [])
        self.assertEqual(data["ignored_field_ids"], [self.fields[1]["id"]])
        self.assertEqual(data["after"]["period"], "2026-11")

    def test_normalized_key_pairing_is_case_sensitive_and_does_not_use_row_ids(self):
        a = self.version([(" A ", "old"), ("lower", "same"), ("e\u0301", "accent")])
        b = self.version([("A", "new"), ("LOWER", "same"), ("é", "accent")])
        value = self.client.get(self.url, self.params(a, b)).json()
        self.assertEqual(
            value["summary"], {"added": 1, "removed": 1, "modified": 2, "unchanged": 0}
        )
        modified = next(row for row in value["results"] if row["change"] == "modified")
        self.assertNotEqual(modified["before_row_id"], modified["after_row_id"])

    def test_invalid_draft_duplicate_real_keys_and_incompatible_schema_return_no_partial_results(
        self,
    ):
        a = self.version([("A", "one")])
        draft = self.editable(a)
        for expected, validated in ((2, 3), (3, None)):
            draft.validated_revision = validated
            draft.save(update_fields=["validated_revision"])
            response = self.client.get(self.url, self.params(a, draft, after_revision=expected))
            self.assertEqual(response.status_code, 409)
            self.assertNotIn("results", response.json())
        b = self.version([("B", "two")])
        VersionRow.objects.create(
            version=b, row_id=uuid4(), values=dict(b.rows.first().values), key_hash="0" * 64
        )
        response = self.client.get(self.url, self.params(a, b))
        self.assertEqual(response.status_code, 409)
        self.assertNotIn("results", response.json())
        changed = deepcopy(self.fields)
        changed[2]["retired"] = True
        schema = SchemaSnapshot.objects.create(master=self.master, fields=changed)
        c = self.version([("C", "three")], schema=schema)
        self.assertEqual(self.client.get(self.url, self.params(a, c)).status_code, 409)

    def test_foreign_document_read_revocation_and_final_permission_check(self):
        a = self.version([("A", "one")])
        b = self.version([("A", "two")])
        resource = Master.objects.create(
            scope=Scope.objects.create(name="Other comparison scope"), name="Foreign"
        )
        foreign = Maestra.objects.create(
            resource=resource, scope_id=resource.scope_id, kind="backs_agrupados"
        )
        Version.objects.filter(pk=b.pk).update(master=foreign)
        self.assertEqual(self.client.get(self.url, self.params(a, b)).status_code, 404)
        Version.objects.filter(pk=b.pk).update(master=self.master)
        original = queries.scan

        def revoke_after_scan(*args):
            value = original(*args)
            Grant.objects.filter(user=self.user, capability="masters.read").update(
                revoked_at=clock.now()
            )
            return value

        with patch("maestras.comparison_queries.scan", side_effect=revoke_after_scan):
            response = self.client.get(self.url, self.params(a, b))
        self.assertEqual(response.status_code, 404)
        self.assertNotIn("results", response.json())
        Grant.objects.filter(user=self.user, capability="masters.read").update(
            revoked_at=clock.now()
        )
        self.assertEqual(self.client.get(self.url, self.params(a, b)).status_code, 404)

    def test_success_has_no_database_writes_and_response_limit_has_no_truncation(self):
        a = self.version([("A", "one")])
        b = self.version([("A", "two")])
        from access.models import AuditEvent

        before = (
            list(VersionRow.objects.order_by("pk").values()),
            list(Draft.objects.order_by("pk").values()),
            AuditEvent.objects.count(),
        )
        self.assertEqual(self.client.get(self.url, self.params(a, b)).status_code, 200)
        self.assertEqual(
            (
                list(VersionRow.objects.order_by("pk").values()),
                list(Draft.objects.order_by("pk").values()),
                AuditEvent.objects.count(),
            ),
            before,
        )
        with patch("maestras.comparison_api.MAX_RESPONSE_BYTES", 100):
            response = self.client.get(self.url, self.params(a, b))
        self.assertEqual(response.status_code, 413)
        self.assertNotIn("results", response.json())
        for limit in ("MAX_INDEX_BYTES", "MAX_PAGE_VALUES_BYTES"):
            with patch("maestras.comparison_queries." + limit, 1):
                response = self.client.get(self.url, self.params(a, b))
            self.assertEqual(response.status_code, 413)
            self.assertNotIn("results", response.json())

    def test_draft_lock_keeps_comparison_consistent_then_old_revision_rejected(self):
        a = self.version([("A", "one")])
        draft = self.editable(a)
        options = queries.request_options(self.params(a, draft))
        observed, release, writer_started = Event(), Event(), Event()
        original = queries.scan

        def held(value, *args):
            if isinstance(value, Draft):
                observed.set()
                if not release.wait(timeout=10):
                    raise RuntimeError("Synthetic comparison timeout")
            return original(value, *args)

        def read():
            close_old_connections()
            try:
                return queries.compare(self.context, self.master.pk, options)
            finally:
                close_old_connections()

        def write():
            close_old_connections()
            try:
                row = draft.rows.first()
                writer_started.set()
                draft_services.change_row(
                    self.context,
                    self.master.pk,
                    draft.pk,
                    {
                        "expected_revision": 3,
                        "values": {self.fields[2]["id"]: "changed after comparison"},
                    },
                    row_id=row.row_id,
                )
            finally:
                close_old_connections()

        with (
            patch("maestras.comparison_queries.scan", side_effect=held),
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            reader = pool.submit(read)
            try:
                self.assertTrue(observed.wait(timeout=10))
                writer = pool.submit(write)
                self.assertTrue(writer_started.wait(timeout=10))
            finally:
                release.set()
            self.assertEqual(reader.result(timeout=20)["summary"]["unchanged"], 1)
            writer.result(timeout=20)
        response = self.client.get(self.url, self.params(a, draft))
        self.assertEqual(response.status_code, 409)
