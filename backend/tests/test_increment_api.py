"""Contract110 owner API tests; synthetic staging and bounded projections only."""

import io
import json
from unittest.mock import patch
from uuid import uuid4

from django.db import connection
from django.test import SimpleTestCase, TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from jsonschema import Draft202012Validator, FormatChecker

from access import clock
from access.contracts import contract
from access.errors import AccessError
from access.models import AuditEvent, Grant, User
from maestras import draft_services, import_services
from maestras.files import MAX_FILE_BYTES, read_table
from maestras.import_diagnostics import report
from maestras.models import ImportPreview, ImportRow, MasterEvent, QualityRuleSnapshot
from maestras.quality_rules import descriptor
from maestras.validation import fingerprint, key_hash
from operations import services
from operations.models import JobArtifact, OperationJob
from tests import test_maestras as fixtures
from tests.test_operations import OperationTests


def historical_preview(case, rows):
    """Stored engine-one evidence for read/report tests, not a new CSV import."""
    rules = descriptor(case.fields, engine_version=1)
    snapshot, _ = QualityRuleSnapshot.objects.get_or_create(
        master=case.master,
        fingerprint=fingerprint(rules),
        defaults={"engine_version": 1, "rules": rules},
    )
    case.draft.quality_snapshot = snapshot
    case.draft.save(update_fields=["quality_snapshot"])
    preview = ImportPreview.objects.create(
        draft=case.draft,
        schema=case.draft.schema,
        quality_snapshot=snapshot,
        draft_revision=case.draft.revision,
        created_by=case.user,
    )
    stored_rows = []
    for number, cells in enumerate(rows, start=2):
        # The three-cell shorthand predates Item; keep it populated so the
        # historical optional Extra contributes exactly one warning per row.
        values = dict(zip([f["id"] for f in case.fields], [*cells, "001"], strict=True))
        stored_rows.append(
            ImportRow(
                preview=preview,
                source_row=number,
                values=values,
                original_values=dict(values),
                key_hash=key_hash(case.fields, values),
            )
        )
    preview.summary, preview.diagnostics = import_services.diagnose_import_rows(
        case.fields, case.draft.period, stored_rows, quality_snapshot=snapshot
    )
    ImportRow.objects.bulk_create(stored_rows)
    preview.save(update_fields=["summary", "diagnostics"])
    return preview


@override_settings(ALLOWED_HOSTS=["testserver"])
class IncrementApiTests(TransactionTestCase):
    setUp = fixtures.MasterTests.setUp
    values = fixtures.MasterTests.values
    add_row = fixtures.MasterTests.add_row
    publish = fixtures.MasterTests.publish
    csv = fixtures.MasterTests.csv
    preview = fixtures.MasterTests.preview
    payload = OperationTests.payload

    def post(self, url, data):
        return self.client.post(
            url,
            json.dumps(data),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
        )

    def schema(self, name, data):
        Draft202012Validator(
            {"$ref": "#/components/schemas/" + name, "components": contract()["components"]},
            format_checker=FormatChecker(),
        ).validate(data)

    def test_jobs_filter_before_count_pages_and_constant_queries(self):
        body = self.payload()
        for _ in range(25):
            OperationJob.objects.create(
                owner=self.user,
                master_id=self.master.pk,
                request_id=uuid4(),
                payload_hash="0" * 64,
                kind="export",
                context=body,
                actor_epoch=self.user.session_epoch,
            )
        other = User.objects.create_user(
            "jobs-invisible@tfm.test", scope=self.scope, status="active"
        )
        for owner, epoch, master in (
            (other, 0, self.master.pk),
            (self.user, 99, self.master.pk),
            (self.user, self.user.session_epoch, uuid4()),
        ):
            OperationJob.objects.create(
                owner=owner,
                master_id=master,
                request_id=uuid4(),
                payload_hash="0" * 64,
                kind="export",
                context=body,
                actor_epoch=epoch,
            )
        with CaptureQueriesContext(connection) as queries:
            response = self.client.get("/api/v1/jobs")
        self.assertEqual(response.status_code, 200, response.content)
        self.schema("OwnOperationJobsPage", response.json())
        self.assertEqual(response.json()["count"], 25)
        self.assertEqual(len(response.json()["results"]), 20)
        first_count = len(queries)
        with CaptureQueriesContext(connection) as queries:
            second = self.client.get("/api/v1/jobs?page=2")
        self.assertEqual(len(second.json()["results"]), 5)
        self.assertEqual(first_count, len(queries))
        self.assertLess(first_count, 12)
        self.assertTrue(all(row["purpose"] == "data" for row in second.json()["results"]))
        for suffix in ("?page=" + ("9" * 400), "?page=1&page=2", "?kind=invalid", "?extra=x"):
            self.assertEqual(self.client.get("/api/v1/jobs" + suffix).status_code, 400)
        Grant.objects.filter(user=self.user, capability="masters.export").update(
            revoked_at=clock.now()
        )
        self.assertEqual(self.client.get("/api/v1/jobs").json()["count"], 0)

    def test_reload_import_resumes_verified_staging_and_unknown_revision_is_null(self):
        job = services.enqueue(
            self.context,
            self.master.pk,
            self.payload("import"),
            content=self.csv([["B1", "202610", "text"]]),
            file_format="csv",
        )
        services.process_once()
        job.refresh_from_db()
        self.assertEqual(job.status, "succeeded", job.error_code)
        result = self.client.get("/api/v1/jobs")
        self.assertEqual(result.status_code, 200, result.content)
        self.schema("OwnOperationJobsPage", result.json())
        item = result.json()["results"][0]
        self.assertEqual(item["context"]["kind"], "import")
        self.assertEqual(item["context"]["import_id"], job.result["import_id"])
        self.assertIsNone(item["context"]["expected_revision"])
        self.assertTrue(item["target_url"].endswith("/imports/" + job.result["import_id"]))
        OperationJob.objects.filter(pk=job.pk).update(
            result={"draft_id": str(self.draft.pk), "import_id": str(uuid4())}
        )
        item = self.client.get("/api/v1/jobs").json()["results"][0]
        self.assertEqual(item["context"]["kind"], "draft")
        self.assertNotIn("/imports/", item["target_url"])

    def test_conflict_preview_reads_requested_ids_without_writes_and_closed_states(self):
        row = self.add_row()
        fields = [self.fields[2]["id"], self.fields[1]["id"], str(uuid4())]
        data = {
            "context": {"kind": "draft", "draft_id": str(self.draft.pk), "base_revision": 0},
            "changes": [
                {
                    "row_id": str(row.row_id),
                    "action": "update",
                    "cells": [
                        {"field_id": f, "base": "client base", "proposed": "local"} for f in fields
                    ],
                },
                {
                    "row_id": str(uuid4()),
                    "action": "update",
                    "cells": [{"field_id": fields[0], "base": None, "proposed": "local"}],
                },
                {
                    "row_id": str(uuid4()),
                    "action": "create",
                    "cells": [{"field_id": fields[0], "base": None, "proposed": "new"}],
                },
                {
                    "row_id": str(row.row_id),
                    "action": "create",
                    "cells": [{"field_id": fields[0], "base": None, "proposed": "collision"}],
                },
            ],
        }
        # Duplicate row IDs are always rejected, then inspect each action separately.
        url = f"/api/v1/masters/{self.master.pk}/conflicts/preview"
        self.assertEqual(self.post(url, data).status_code, 400)
        data["changes"] = data["changes"][:3]
        before = (AuditEvent.objects.count(), MasterEvent.objects.count(), self.draft.revision)
        response = self.post(url, data)
        self.assertEqual(response.status_code, 200, response.content)
        self.schema("MasterConflictPreview", response.json())
        self.assertEqual(
            [r["state"] for r in response.json()["rows"]], ["present", "deleted", "new"]
        )
        self.assertEqual(
            [c["field_state"] for c in response.json()["rows"][0]["cells"]],
            ["active", "protected", "missing"],
        )
        self.assertEqual(response.json()["rows"][0]["cells"][0]["current"], "text")
        self.draft.refresh_from_db()
        self.assertEqual(
            (AuditEvent.objects.count(), MasterEvent.objects.count(), self.draft.revision), before
        )
        self.assertEqual(response.json()["base_source"], "client_supplied_reference")
        self.assertEqual(
            self.client.post(url, json.dumps(data), content_type="application/json").status_code,
            403,
        )
        raw = b" " * (2 * 1024 * 1024 + 1)
        response = self.client.post(
            url,
            raw,
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 413)
        self.assertEqual(response.json()["code"], "validation_error")

    def test_diagnostics_complete_paged_retired_and_locally_created_positions(self):
        preview = historical_preview(self, [["DUP", "202610", ""] for _ in range(151)])
        base = self.prefix + f"/imports/{preview.pk}/diagnostics"
        params = {
            "expected_revision": preview.revision,
            "expected_draft_revision": self.draft.revision,
        }
        response = self.client.get(base, params)
        self.assertEqual(response.status_code, 200, response.content)
        self.schema("MasterImportObservationsPage", response.json())
        self.assertEqual(response.json()["count"], 302)
        self.assertEqual(len(response.json()["results"]), 50)
        self.assertEqual(response.json()["first_issue"]["row_position"], 1)
        self.assertEqual(response.json()["first_issue"]["source_row_number"], 2)
        self.assertEqual(
            self.client.get(base, {**params, "severity": "error"}).json()["count"], 151
        )
        self.assertEqual(self.client.get(base, {**params, "page": 8}).json()["results"], [])
        self.assertEqual(
            self.client.get(base, {**params, "expected_revision": 99}).status_code, 409
        )
        issue = {
            "code": "blank_value",
            "severity": "warning",
            "field_ids": [self.fields[2]["id"]],
            "row_ids": [],
            "count": 1,
        }
        local = ImportRow.objects.create(
            preview=preview,
            source_row=999,
            locally_created=True,
            values={},
            key_hash="x" * 64,
            diagnostics=[issue],
        )
        first = preview.rows.order_by("source_row").first()
        first.retired = True
        first.save(update_fields=["retired"])
        last = self.client.get(base, {**params, "page": 7})
        self.assertEqual(last.json()["count"], 301)
        self.assertEqual(last.json()["results"][0]["row_id"], str(local.row_id))
        self.assertIsNone(last.json()["results"][0]["source_row_number"])
        self.assertNotIn("values", last.json()["results"][0])

    def test_report_job_full_xlsx_idempotency_permissions_cas_and_no_confirmation(self):
        preview = historical_preview(self, [["DUP", "202610", ""] for _ in range(151)])
        url = self.prefix + f"/imports/{preview.pk}/diagnostics/report-jobs"
        body = {
            "request_id": str(uuid4()),
            "expected_revision": preview.revision,
            "expected_draft_revision": self.draft.revision,
        }
        self.assertEqual(
            self.client.post(url, json.dumps(body), content_type="application/json").status_code,
            403,
        )
        response = self.post(url, body)
        self.assertEqual(response.status_code, 202, response.content)
        self.schema("OperationJobResponse", response.json())
        job_id = response.json()["job"]["id"]
        self.assertEqual(self.post(url, body).json()["job"]["id"], job_id)
        services.process_once()
        job = OperationJob.objects.get(pk=job_id)
        self.assertEqual(job.status, "succeeded", job.error_code)
        downloaded = self.client.get(f"/api/v1/jobs/{job_id}/download")
        self.assertEqual(downloaded.status_code, 200, downloaded.content)
        headers, rows = read_table(downloaded.content, "xlsx")
        self.assertEqual(len(rows), 302)
        self.assertNotIn("values", headers)
        self.assertNotIn("DUP", str(rows))
        listed = self.client.get("/api/v1/jobs").json()["results"][0]
        self.assertEqual(listed["purpose"], "diagnostics")
        self.assertEqual(self.draft.rows.count(), 0)
        preview.refresh_from_db()
        self.assertEqual(preview.status, "preview")
        ImportPreview.objects.filter(pk=preview.pk).update(revision=1)
        self.assertEqual(self.client.get(f"/api/v1/jobs/{job_id}/download").status_code, 409)
        Grant.objects.filter(user=self.user, capability="masters.export").update(
            revoked_at=clock.now()
        )
        self.assertEqual(self.client.get("/api/v1/jobs").json()["count"], 0)
        self.assertEqual(
            self.post(
                url, {**body, "request_id": str(uuid4()), "expected_revision": 1}
            ).status_code,
            404,
        )

    def test_groups_are_separated_by_verified_period_without_notice_history_edits(self):
        self.add_row()
        draft_services.validate_draft(
            self.context, self.master.pk, self.draft.pk, {"expected_revision": self.draft.revision}
        )
        self.publish()
        self.master.refresh_from_db()
        self.draft = draft_services.create_draft(
            self.context,
            self.master.pk,
            {"expected_revision": self.master.revision, "period": "2026-11"},
        )
        self.add_row("NOV")
        draft_services.validate_draft(
            self.context, self.master.pk, self.draft.pk, {"expected_revision": self.draft.revision}
        )
        from maestras.publication_services import publish_draft

        publish_draft(
            self.context,
            self.master.pk,
            self.draft.pk,
            {
                "expected_revision": self.draft.revision,
                "request_id": str(uuid4()),
                "period": "2026-11",
                "reason": "Synthetic",
            },
        )
        from notifications.models import Notification

        before = list(Notification.objects.order_by("pk").values())
        response = self.client.get("/api/v1/notifications/groups")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["count"], 2)
        self.assertEqual(
            {r["master_context"]["period"] for r in response.json()["results"]},
            {"2026-10", "2026-11"},
        )
        self.assertEqual(list(Notification.objects.order_by("pk").values()), before)

    def test_source_and_version_job_context_visibility_and_period_binding(self):
        from maestras.models import SourceFile

        source = SourceFile.objects.create(
            master=self.master,
            name="Synthetic",
            period="2026-10",
            format="csv",
            sha256="a" * 64,
            original_path="private-unused-path",
            schema=self.draft.schema,
        )
        mismatch = SourceFile.objects.create(
            master=self.master,
            name="SyntheticOther",
            period="2026-09",
            format="csv",
            sha256="b" * 64,
            original_path="private-unused-path",
            schema=self.draft.schema,
        )
        for original in (source, mismatch):
            payload = self.payload("import", source_id=str(original.pk))
            OperationJob.objects.create(
                owner=self.user,
                master_id=self.master.pk,
                request_id=uuid4(),
                payload_hash="0" * 64,
                kind="import",
                context=payload,
                actor_epoch=self.user.session_epoch,
            )
        payload = self.payload(context={"kind": "source", "source_id": str(source.pk)})
        OperationJob.objects.create(
            owner=self.user,
            master_id=self.master.pk,
            request_id=uuid4(),
            payload_hash="0" * 64,
            kind="export",
            context=payload,
            actor_epoch=self.user.session_epoch,
        )
        self.add_row()
        draft_services.validate_draft(
            self.context, self.master.pk, self.draft.pk, {"expected_revision": self.draft.revision}
        )
        version = self.publish()
        payload = self.payload(context={"kind": "version", "version_id": str(version.pk)})
        OperationJob.objects.create(
            owner=self.user,
            master_id=self.master.pk,
            request_id=uuid4(),
            payload_hash="0" * 64,
            kind="export",
            context=payload,
            actor_epoch=self.user.session_epoch,
        )
        response = self.client.get("/api/v1/jobs")
        self.assertEqual(response.status_code, 200, response.content)
        self.schema("OwnOperationJobsPage", response.json())
        self.assertEqual(response.json()["count"], 3)
        self.assertEqual(
            {item["context"]["kind"] for item in response.json()["results"]},
            {"draft", "source", "version"},
        )
        self.assertNotIn("private-unused-path", str(response.json()))

    def test_conflict_response_limit_is_integral_and_retired_fields_are_not_writable(self):
        from maestras.models import DraftRow, SchemaSnapshot

        records = []
        for index in range(32):
            records.append(
                DraftRow(
                    draft=self.draft,
                    values={
                        self.fields[0]["id"]: str(index),
                        self.fields[1]["id"]: "202610",
                        self.fields[2]["id"]: "x" * 32767,
                    },
                    key_hash=f"{index:064x}",
                )
            )
        DraftRow.objects.bulk_create(records)
        context = {"kind": "draft", "draft_id": str(self.draft.pk), "base_revision": 0}
        changes = [
            {
                "row_id": str(row.row_id),
                "action": "update",
                "cells": [
                    {"field_id": self.fields[2]["id"], "base": "b" * 32767, "proposed": None}
                ],
            }
            for row in records
        ]
        url = f"/api/v1/masters/{self.master.pk}/conflicts/preview"
        response = self.post(url, {"context": context, "changes": changes})
        self.assertEqual(response.status_code, 413, response.content)
        self.assertNotIn("rows", response.json())
        fields = [dict(f) for f in self.fields]
        fields[2]["retired"] = True
        self.draft.schema = SchemaSnapshot.objects.create(master=self.master, fields=fields)
        self.draft.save(update_fields=["schema"])
        response = self.post(
            url,
            {
                "context": context,
                "changes": [
                    {
                        "row_id": str(records[0].row_id),
                        "action": "create",
                        "cells": [
                            {"field_id": self.fields[2]["id"], "base": None, "proposed": None}
                        ],
                    }
                ],
            },
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["rows"][0]["state"], "new_id_collision")
        self.assertEqual(response.json()["rows"][0]["cells"][0]["field_state"], "retired")

    def test_import_conflict_can_explain_changed_parent_and_confirmed_context_without_writing(self):
        preview = self.preview([["B1", "202610", "PRIVATE-CELL"]])
        row = preview.rows.get()
        self.add_row("CONCURRENT")
        ImportPreview.objects.filter(pk=preview.pk).update(status="confirmed")
        context = {
            "kind": "import",
            "draft_id": str(self.draft.pk),
            "import_id": str(preview.pk),
            "base_revision": 0,
            "base_draft_revision": 0,
        }
        body = {
            "context": context,
            "changes": [
                {
                    "row_id": str(row.row_id),
                    "action": "update",
                    "cells": [
                        {
                            "field_id": self.fields[2]["id"],
                            "base": "old client reference",
                            "proposed": "local pending",
                        }
                    ],
                }
            ],
        }
        before = preview.rows.values().get()
        response = self.post(f"/api/v1/masters/{self.master.pk}/conflicts/preview", body)
        self.assertEqual(response.status_code, 200, response.content)
        self.schema("MasterConflictPreview", response.json())
        self.assertEqual(response.json()["current_draft_revision"], self.draft.revision)
        self.assertEqual(response.json()["rows"][0]["cells"][0]["current"], "PRIVATE-CELL")
        self.assertEqual(preview.rows.values().get(), before)
        Grant.objects.filter(user=self.user, capability="masters.import").update(
            revoked_at=clock.now()
        )
        self.assertEqual(
            self.post(f"/api/v1/masters/{self.master.pk}/conflicts/preview", body).status_code, 404
        )


class ReportBoundTests(SimpleTestCase):
    def test_report_limit_is_integral_and_static_before_artifact_write(self):
        item = {
            "code": "blank_value",
            "severity": "warning",
            "row_id": str(uuid4()),
            "row_position": 1,
            "source_row_number": None,
            "field_id": None,
            "column_number": None,
        }
        with (
            patch(
                "maestras.import_diagnostics.observations",
                return_value=(item for _ in range(100001)),
            ),
            patch("maestras.files.write_xlsx", side_effect=AssertionError("Partial export")),
        ):
            with self.assertRaises(AccessError) as error:
                report([], [], lambda *_: None)
        self.assertEqual(error.exception.code, "service_unavailable")
        with patch("maestras.files.write_xlsx", return_value=b"x" * (MAX_FILE_BYTES + 1)):
            with self.assertRaises(AccessError) as error:
                report([], [], lambda *_: None)
        self.assertEqual(error.exception.code, "service_unavailable")


def increment_wire_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        ["tests.test_increment_api.IncrementApiTests", "tests.test_increment_api.ReportBoundTests"]
    )


def contrast_delta_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_increment_api.IncrementApiTests.test_import_conflict_can_explain_changed_parent_and_confirmed_context_without_writing",
            "tests.test_increment_api.IncrementApiTests.test_conflict_preview_reads_requested_ids_without_writes_and_closed_states",
            "tests.test_increment_api.IncrementApiTests.test_conflict_response_limit_is_integral_and_retired_fields_are_not_writable",
            "tests.test_increment_api.IncrementApiTests.test_diagnostics_complete_paged_retired_and_locally_created_positions",
        ]
    )


@override_settings(ALLOWED_HOSTS=["testserver"])
class DiagnosticsCapacityTests(TransactionTestCase):
    setUp = fixtures.MasterTests.setUp
    csv = fixtures.MasterTests.csv
    preview = fixtures.MasterTests.preview
    post = IncrementApiTests.post

    def test_maximum_blank_observations_are_counted_in_sql_without_domain_locks(self):
        import time
        import tracemalloc
        from concurrent.futures import ThreadPoolExecutor

        from django.db import close_old_connections, transaction

        from maestras.models import Draft, Maestra, SchemaSnapshot
        from maestras.validation import fields_from_headers

        preview = self.preview([["ONE", "202610", ""]])
        fields = fields_from_headers(
            self.master.pk,
            self.master.kind,
            ["Back_Office_BA", "Periodo", "Extra", "Item"] + [f"Field-{i}" for i in range(96)],
        )
        preview.schema = SchemaSnapshot.objects.create(master=self.master, fields=fields)
        preview.save(update_fields=["schema"])
        preview.rows.all().delete()
        issue = {
            "code": "blank_value",
            "severity": "warning",
            "field_ids": [f["id"] for f in fields],
            "row_ids": [],
            "count": 100,
        }
        for start in range(0, 30000, 500):
            ImportRow.objects.bulk_create(
                [
                    ImportRow(
                        preview=preview,
                        source_row=i + 2,
                        values={},
                        key_hash=f"{i:064x}",
                        diagnostics=[issue],
                    )
                    for i in range(start, start + 500)
                ],
                batch_size=500,
            )
        owner, master, draft, import_id = self.user.pk, self.master.pk, self.draft.pk, preview.pk
        lock_wait = []

        def writer():
            close_old_connections()
            before = time.monotonic()
            try:
                with transaction.atomic():
                    with connection.cursor() as cursor:
                        cursor.execute("SET LOCAL lock_timeout='500ms'")
                    User.objects.select_for_update().get(pk=owner)
                    Maestra.objects.select_for_update().get(pk=master)
                    Draft.objects.select_for_update().get(pk=draft)
                    ImportPreview.objects.select_for_update().get(pk=import_id)
                lock_wait.append(time.monotonic() - before)
            finally:
                close_old_connections()

        called = False
        with ThreadPoolExecutor(max_workers=1) as pool:

            def wrapper(execute, sql, params, many, context):
                nonlocal called
                if "COUNT(DISTINCT" in sql and not called:
                    called = True
                    pool.submit(writer).result(timeout=3)
                try:
                    return execute(sql, params, many, context)
                except Exception as exc:
                    print("CAPACITY_DATABASE_ERROR_TYPE " + type(exc).__name__)
                    raise

            tracemalloc.start()
            begin = time.monotonic()
            try:
                with connection.execute_wrapper(wrapper):
                    response = self.client.get(
                        self.prefix + f"/imports/{preview.pk}/diagnostics",
                        {"expected_revision": 0, "expected_draft_revision": self.draft.revision},
                    )
                elapsed = time.monotonic() - begin
                peak = tracemalloc.get_traced_memory()[1]
            finally:
                tracemalloc.stop()
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["count"], 3000000)
        self.assertEqual(len(response.json()["results"]), 50)
        self.assertTrue(called)
        self.assertLess(lock_wait[0], 1)
        self.assertLess(peak, 32 * 1024 * 1024)
        print(
            "DIAGNOSTICS_CAPACITY "
            + json.dumps(
                {
                    "observations": 3000000,
                    "elapsed_ms": round(elapsed * 1000),
                    "python_peak_bytes": peak,
                    "domain_lock_wait_ms": round(lock_wait[0] * 1000),
                }
            )
        )

    def test_report_cancellation_during_writing_keeps_no_artifact_or_xml_temp(self):
        from openpyxl.worksheet._writer import ALL_TEMP_FILES

        preview = historical_preview(self, [[f"KEY-{i}", "202610", ""] for i in range(501)])
        url = self.prefix + f"/imports/{preview.pk}/diagnostics/report-jobs"
        body = {
            "request_id": str(uuid4()),
            "expected_revision": 0,
            "expected_draft_revision": self.draft.revision,
        }
        response = self.post(url, body)
        self.assertEqual(response.status_code, 202, response.content)
        job_id = response.json()["job"]["id"]
        writing = False
        seen = []
        original = services.progress

        def cancel(job, completed, total):
            nonlocal writing
            seen.append((completed, total, connection.in_atomic_block))
            if writing:
                services.cancel(self.context, job.pk)
            return original(job, completed, total)

        before = set(ALL_TEMP_FILES)
        from maestras.files import write_xlsx as real_write

        def write(*args, **kwargs):
            nonlocal writing
            writing = True
            try:
                return real_write(*args, **kwargs)
            finally:
                writing = False

        with (
            patch("operations.services.progress", side_effect=cancel),
            patch("maestras.files.write_xlsx", side_effect=write),
        ):
            services.process_once()
        job = OperationJob.objects.get(pk=job_id)
        self.assertEqual(job.status, "cancelled")
        self.assertIsNone(job.result)
        self.assertFalse(JobArtifact.objects.filter(job=job).exists())
        self.assertEqual(set(ALL_TEMP_FILES), before)
        self.assertTrue(any(total is None for _, total, _ in seen))
        self.assertTrue(all(not atomic for _, _, atomic in seen))


def capacity_delta_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_increment_api.DiagnosticsCapacityTests",
            "tests.test_increment_api.IncrementApiTests.test_diagnostics_complete_paged_retired_and_locally_created_positions",
            "tests.test_increment_api.IncrementApiTests.test_report_job_full_xlsx_idempotency_permissions_cas_and_no_confirmation",
            "tests.test_increment_api.ReportBoundTests",
            "tests.test_master_files.MasterFileTests.test_generated_csv_unicode_formula_prefixes_and_exact_xlsx_text",
        ]
    )


@override_settings(ALLOWED_HOSTS=["testserver"])
class DiagnosticSecurityDeltaTests(TransactionTestCase):
    setUp = fixtures.MasterTests.setUp
    csv = fixtures.MasterTests.csv
    preview = fixtures.MasterTests.preview
    post = IncrementApiTests.post

    def test_revocation_during_read_snapshot_discards_all_remote_observations(self):
        from concurrent.futures import ThreadPoolExecutor

        from django.db import close_old_connections, transaction

        preview = self.preview([["ONE", "202610", ""]])
        owner = self.user.pk
        changed = False

        def revoke():
            close_old_connections()
            try:
                with transaction.atomic():
                    User.objects.select_for_update().get(pk=owner)
                    Grant.objects.filter(user_id=owner, capability="masters.import").update(
                        revoked_at=clock.now()
                    )
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=1) as pool:

            def wrapper(execute, sql, params, many, context):
                nonlocal changed
                if "COUNT(DISTINCT" in sql and not changed:
                    changed = True
                    pool.submit(revoke).result(timeout=3)
                return execute(sql, params, many, context)

            with connection.execute_wrapper(wrapper):
                response = self.client.get(
                    self.prefix + f"/imports/{preview.pk}/diagnostics",
                    {"expected_revision": 0, "expected_draft_revision": self.draft.revision},
                )
        self.assertTrue(changed)
        self.assertEqual(response.status_code, 404, response.content)
        self.assertNotIn("results", response.json())

    def test_report_snapshot_cancel_checks_blocks_before_xlsx_and_without_domain_transaction(self):
        preview = historical_preview(self, [[f"KEY-{i}", "202610", ""] for i in range(501)])
        response = self.post(
            self.prefix + f"/imports/{preview.pk}/diagnostics/report-jobs",
            {
                "request_id": str(uuid4()),
                "expected_revision": 0,
                "expected_draft_revision": self.draft.revision,
            },
        )
        self.assertEqual(response.status_code, 202, response.content)
        job_id = response.json()["job"]["id"]
        original = services.progress
        seen = []

        def cancel(job, completed, total):
            seen.append((completed, total, connection.in_atomic_block))
            services.cancel(self.context, job.pk)
            return original(job, completed, total)

        with (
            patch("operations.services.progress", side_effect=cancel),
            patch(
                "maestras.files.write_xlsx",
                side_effect=AssertionError("Cancelled preparation reached writer"),
            ),
        ):
            services.process_once()
        self.assertEqual(OperationJob.objects.get(pk=job_id).status, "cancelled")
        self.assertEqual(seen[0], (500, None, False))
        self.assertFalse(JobArtifact.objects.filter(job_id=job_id).exists())


def diagnostic_security_delta_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_increment_api.DiagnosticSecurityDeltaTests",
            "tests.test_increment_api.DiagnosticsCapacityTests.test_report_cancellation_during_writing_keeps_no_artifact_or_xml_temp",
            "tests.test_increment_api.IncrementApiTests.test_report_job_full_xlsx_idempotency_permissions_cas_and_no_confirmation",
            "tests.test_increment_api.IncrementApiTests.test_diagnostics_complete_paged_retired_and_locally_created_positions",
            "tests.test_increment_api.ReportBoundTests",
            "tests.test_master_files.MasterFileTests.test_generated_csv_unicode_formula_prefixes_and_exact_xlsx_text",
        ]
    )


@override_settings(ALLOWED_HOSTS=["testserver"])
class ReportFinalBoundaryTests(TransactionTestCase):
    setUp = fixtures.MasterTests.setUp
    csv = fixtures.MasterTests.csv
    preview = fixtures.MasterTests.preview
    post = IncrementApiTests.post

    def test_snapshot_aborts_at_limit_before_copying_entire_staging(self):
        from maestras.models import SchemaSnapshot
        from maestras.validation import fields_from_headers

        preview = self.preview([["ONE", "202610", ""]])
        fields = fields_from_headers(
            self.master.pk,
            self.master.kind,
            ["Back_Office_BA", "Periodo", "Extra", "Item"] + [f"Field-{i}" for i in range(96)],
        )
        preview.schema = SchemaSnapshot.objects.create(master=self.master, fields=fields)
        preview.save(update_fields=["schema"])
        preview.rows.all().delete()
        issue = {
            "code": "blank_value",
            "severity": "warning",
            "field_ids": [f["id"] for f in fields],
            "row_ids": [],
            "count": 100,
        }
        ImportRow.objects.bulk_create(
            [
                ImportRow(
                    preview=preview,
                    source_row=i + 2,
                    values={},
                    key_hash=f"{i:064x}",
                    diagnostics=[issue],
                )
                for i in range(1002)
            ],
            batch_size=250,
        )
        response = self.post(
            self.prefix + f"/imports/{preview.pk}/diagnostics/report-jobs",
            {
                "request_id": str(uuid4()),
                "expected_revision": 0,
                "expected_draft_revision": self.draft.revision,
            },
        )
        self.assertEqual(response.status_code, 202, response.content)
        from maestras.import_diagnostics import observations as original

        calls = 0

        def count(*args, **kwargs):
            nonlocal calls
            calls += 1
            return original(*args, **kwargs)

        with (
            patch("maestras.import_diagnostics.observations", side_effect=count),
            patch(
                "maestras.files.write_xlsx",
                side_effect=AssertionError("Oversized snapshot reached writer"),
            ),
        ):
            services.process_once()
        job = OperationJob.objects.get(pk=response.json()["job"]["id"])
        self.assertEqual((job.status, job.error_code), ("failed", "service_unavailable"))
        self.assertEqual(calls, 1001)
        self.assertFalse(JobArtifact.objects.filter(job=job).exists())
        self.assertIsNone(job.result)


class ReportFullArtifactTests(SimpleTestCase):
    def test_exact_limit_100000_is_written_as_complete_text_xlsx(self):
        import time

        from openpyxl import load_workbook

        fields = [str(uuid4()) for _ in range(4)]

        def items():
            row_id = None
            for index in range(100000):
                if index % 4 == 0:
                    row_id = str(uuid4())
                yield {
                    "code": "blank_value",
                    "severity": "warning",
                    "row_id": row_id,
                    "row_position": index // 4 + 1,
                    "source_row_number": index // 4 + 2,
                    "field_id": fields[index % 4],
                    "column_number": index % 4 + 1,
                }

        checkpoints = []
        started = time.monotonic()
        with patch("maestras.import_diagnostics.observations", return_value=items()):
            result = report([], [], lambda n, total: checkpoints.append((n, total)))
        content = result["content"]
        self.assertLessEqual(len(content), MAX_FILE_BYTES)
        book = load_workbook(io.BytesIO(content), read_only=True, data_only=False)
        try:
            count = 0
            for count, row in enumerate(book["Datos"].iter_rows(), 1):
                self.assertEqual(row[0].data_type, "s")
            self.assertEqual(count, 100001)
        finally:
            book.close()
        self.assertEqual(checkpoints[-1], (100000, 100000))
        self.assertGreaterEqual(len(checkpoints), 400)
        print(
            "REPORT_FULL_ARTIFACT "
            + json.dumps(
                {
                    "observations": 100000,
                    "bytes": len(content),
                    "elapsed_ms": round((time.monotonic() - started) * 1000),
                }
            )
        )


def report_final_boundary_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_increment_api.ReportFinalBoundaryTests",
            "tests.test_increment_api.ReportFullArtifactTests",
        ]
    )


def list_boundary_delta_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_increment_api.IncrementApiTests.test_jobs_filter_before_count_pages_and_constant_queries",
            "tests.test_increment_api.IncrementApiTests.test_reload_import_resumes_verified_staging_and_unknown_revision_is_null",
            "tests.test_increment_api.IncrementApiTests.test_source_and_version_job_context_visibility_and_period_binding",
        ]
    )
