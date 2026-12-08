"""Increment110 HTTP deltas, PREPARED ONLY until root freezes/authorizes PG.

Existing run-postgres.ps1 -TestLabel increment_acceptance_scenarios selects
these cases. All factories run solely inside its isolated test database and
TemporaryDirectory; this module does not read browser accounts or live data.
"""

import hashlib
import io
import json
import uuid
from pathlib import Path
from urllib.parse import urlencode

from access import clock
from access.models import Area, AuditEvent, Grant, Membership
from django.core.serializers.json import DjangoJSONEncoder
from django.db import DatabaseError, connection, transaction
from django.db.migrations.executor import MigrationExecutor
from django.test import TestCase, TransactionTestCase
from maestras.models import (
    Draft,
    DraftRow,
    ImportPreview,
    ImportRow,
    MasterEvent,
    ResponsibilityDesignation,
    SchemaSnapshot,
    SourceFile,
    Version,
    VersionRow,
)
from master_acceptance_fixtures import MasterAcceptanceFixtureMixin
from master_samples import MU_KEY_FIELDS, PERIOD_FIELD, matrix_rows
from notifications.models import Notification, NotificationOutbox
from openpyxl import load_workbook
from operations.models import JobArtifact, OperationJob


def digest(value):
    return hashlib.sha256(
        json.dumps(value, cls=DjangoJSONEncoder, sort_keys=True).encode()
    ).hexdigest()


class IncrementFixture(MasterAcceptanceFixtureMixin):
    def setUp(self):
        super().setUp()
        area = Area.objects.create(
            scope=self.scope,
            code="QA-" + uuid.uuid4().hex[:24],
            name="Área sintética incremental",
        )
        Membership.objects.create(
            user=self.reader, area=area, role="operator", created_by=self.admin
        )
        for master in (self.mu, self.backs):
            ResponsibilityDesignation.objects.create(
                master=master,
                responsible=self.reader,
                assigned_by=self.admin,
                assigned_at=clock.now(),
            )

    def domain_digest(self):
        models = (
            Draft,
            DraftRow,
            ImportPreview,
            ImportRow,
            MasterEvent,
            SchemaSnapshot,
            SourceFile,
            Version,
            VersionRow,
            Notification,
            NotificationOutbox,
            OperationJob,
            JobArtifact,
        )
        tables = {
            model._meta.label: list(model.objects.order_by("pk").values())
            for model in models
        }
        files = {
            str(path.relative_to(self.private_storage.name)): hashlib.sha256(
                path.read_bytes()
            ).hexdigest()
            for path in Path(self.private_storage.name).rglob("*")
            if path.is_file()
        }
        return {
            "domain": digest({"tables": tables, "files": files}),
            "audit": {
                str(row["id"]): row
                for row in AuditEvent.objects.order_by("pk").values()
            },
        }

    def assert_domain_unchanged(self, before):
        after = self.domain_digest()
        self.assertEqual(before["domain"], after["domain"])
        self.assertTrue(
            set(before["audit"]).issubset(after["audit"]),
            "Previous audit rows must not disappear",
        )
        for identifier, row in before["audit"].items():
            self.assertEqual(
                digest(row),
                digest(after["audit"][identifier]),
                "Previous audit row changed",
            )
        allowed = {
            "csrf.reject": {"denied"},
            "listOwnOperationJobs": {"validation_error"},
            "previewMasterConflicts": {
                "validation_error",
                "csrf_failed",
                "not_found",
                "permission_denied",
            },
            "listMasterImportDiagnostics": {
                "validation_error",
                "conflict",
                "not_found",
                "permission_denied",
            },
            "createMasterImportDiagnosticsReportJob": {
                "not_found",
                "permission_denied",
            },
            "downloadOperationJob": {"not_found", "permission_denied"},
        }
        correlations = set()
        for identifier in set(after["audit"]) - set(before["audit"]):
            row = after["audit"][identifier]
            self.assertIn(row["action"], allowed)
            self.assertIn(row["outcome"], allowed[row["action"]])
            actors = {self.reader.pk, self.outsider.pk}
            if row["action"] == "csrf.reject":
                self.assertIsNone(row["actor_id"])
                self.assertIsNone(row["account_id"])
                self.assertIsNone(row["scope_id"])
                actors.add(None)
            self.assertIn(row["actor_id"], actors)
            self.assertIn(row["account_id"], {None, row["actor_id"]})
            self.assertIn(row["scope_id"], {self.scope.pk, self.other.pk, None})
            self.assertIsInstance(row["correlation_id"], uuid.UUID)
            self.assertNotEqual(uuid.UUID(row["details"]["operation_id"]).int, 0)
            key = (row["correlation_id"], row["action"], row["outcome"])
            self.assertNotIn(
                key, correlations, "Repeated security audit for one denial"
            )
            correlations.add(key)

    def terminal_export_receipt(self, draft, owner=None, epoch=None):
        owner = owner or self.reader
        payload = {
            "request_id": str(uuid.uuid4()),
            "kind": "export",
            "format": "xlsx",
            "context": {
                "kind": "draft",
                "draft_id": draft["id"],
                "expected_revision": draft["revision"],
            },
        }
        return OperationJob.objects.create(
            owner=owner,
            actor_epoch=owner.session_epoch if epoch is None else epoch,
            master_id=draft["master_id"],
            request_id=payload["request_id"],
            payload_hash=digest(payload),
            kind="export",
            context=payload,
            status="cancelled",
            phase="done",
        )

    def staging(self, count=121):
        draft = self.draft()
        row = matrix_rows("202610")[0]
        preview = self.upload_preview(
            draft, [dict(row) for _ in range(count)], (*MU_KEY_FIELDS, PERIOD_FIELD)
        )
        path = self.draft_path(draft) + f"/imports/{preview['id']}"
        return draft, preview, path

    def observations(self, preview, path, **extra):
        query = {
            "expected_revision": preview["revision"],
            "expected_draft_revision": preview["draft_revision"],
            **extra,
        }
        return self.client_owner.get(
            "/api/v1" + path + "/diagnostics?" + urlencode(query)
        )


class OwnOperationsIncrementAcceptance(IncrementFixture, TestCase):
    def test_owner_epoch_authority_filter_before_count_and_pagination_without_writes(
        self,
    ):
        draft = self.draft()
        own = [self.terminal_export_receipt(draft) for _ in range(21)]
        self.terminal_export_receipt(draft, owner=self.outsider)
        self.terminal_export_receipt(draft, epoch=self.reader.session_epoch + 1)
        backs = self.draft(self.backs)
        self.terminal_export_receipt(backs)
        Grant.objects.filter(
            user=self.reader, resource=self.backs.resource, capability="masters.export"
        ).delete()
        before = self.domain_digest()
        first = self.get_json("/jobs?kind=export&status=cancelled")
        second = self.get_json("/jobs?kind=export&status=cancelled&page=2")
        self.assertEqual(
            (first["count"], len(first["results"]), len(second["results"])), (21, 20, 1)
        )
        ids = [item["job"]["id"] for item in first["results"] + second["results"]]
        expected = [
            str(job.pk)
            for job in sorted(
                own, key=lambda job: (job.created_at, job.pk), reverse=True
            )
        ]
        self.assertEqual(ids, expected)
        for item in first["results"]:
            self.assertEqual(
                set(item),
                {"job", "master", "period", "target_url", "context", "purpose"},
            )
            self.assertEqual(item["purpose"], "data")
            self.assertEqual(item["master"]["id"], draft["master_id"])
            self.assertTrue(
                item["target_url"] is None or item["target_url"].startswith("/")
            )
        self.assert_domain_unchanged(before)
        Grant.objects.filter(
            user=self.reader, resource=self.mu.resource, capability="masters.export"
        ).delete()
        before = self.domain_digest()
        self.assertEqual(self.get_json("/jobs")["count"], 0)
        self.assert_domain_unchanged(before)

    def test_bad_filters_duplicate_queries_and_extreme_page_leave_domain_unchanged(
        self,
    ):
        self.terminal_export_receipt(self.draft())
        before = self.domain_digest()
        for query in (
            "page=" + "9" * 400,
            "page=0",
            "page=1&page=2",
            "status=x",
            "kind=x",
            "owner_id=" + str(self.outsider.pk),
        ):
            with self.subTest(query=query[:64]):
                self.assertEqual(
                    self.client_owner.get("/api/v1/jobs?" + query).status_code, 400
                )
                self.assert_domain_unchanged(before)


class NotificationPeriodIncrementAcceptance(IncrementFixture, TestCase):
    def test_groups_separate_periods_and_preferences_restore_unchanged_history(self):
        for period in ("2026-10", "2026-11"):
            draft = self.draft(period=period)
            self.add_row(draft, matrix_rows(period.replace("-", ""))[0])
            published, _, _ = self.publish(draft)
            self.assertEqual(published.status_code, 200)
        before = self.domain_digest()
        groups = self.get_json("/notifications/groups?read_status=all")
        publications = [
            item for item in groups["results"] if item["kind"] == "master.published"
        ]
        self.assertEqual(len(publications), 2)
        self.assertEqual(
            {item["master_context"]["period"] for item in publications},
            {"2026-10", "2026-11"},
        )
        self.assert_domain_unchanged(before)
        history_before = digest(list(Notification.objects.order_by("pk").values()))
        preferences = self.get_json("/notifications/preferences")
        response = self.post(
            self.client_owner,
            "/notifications/preferences",
            {
                "expected_revision": preferences["revision"],
                "preferences": {
                    **preferences["preferences"],
                    "master_publications": False,
                },
            },
            method="patch",
        )
        self.assertEqual(response.status_code, 200)
        self.assertFalse(
            any(
                item["kind"] == "master.published"
                for item in self.get_json("/notifications/groups")["results"]
            )
        )
        restored = self.post(
            self.client_owner,
            "/notifications/preferences",
            {
                "expected_revision": response.json()["revision"],
                "preferences": preferences["preferences"],
            },
            method="patch",
        )
        self.assertEqual(restored.status_code, 200)
        self.assertEqual(
            digest(list(Notification.objects.order_by("pk").values())), history_before
        )
        again = self.get_json("/notifications/groups?read_status=all")
        self.assertEqual(
            {
                item["id"]
                for item in again["results"]
                if item["kind"] == "master.published"
            },
            {item["id"] for item in publications},
        )


class ConflictPreviewIncrementAcceptance(IncrementFixture, TestCase):
    def body(self, draft, row_id=None, field_id=None, action="update"):
        return {
            "context": {
                "kind": "draft",
                "draft_id": draft["id"],
                "base_revision": draft["revision"],
            },
            "changes": [
                {
                    "row_id": row_id or str(uuid.uuid4()),
                    "action": action,
                    "cells": [
                        {
                            "field_id": field_id or draft["schema"]["fields"][0]["id"],
                            "base": "client reference",
                            "proposed": "QA proposed",
                        }
                    ],
                }
            ],
        }

    def test_current_snapshot_and_client_reference_never_write_or_merge(self):
        draft = self.draft()
        self.add_row(draft, matrix_rows()[0])
        row = DraftRow.objects.get(draft_id=draft["id"])
        field = draft["schema"]["fields"][0]["id"]
        current = row.values[field]
        body = self.body(draft, str(row.row_id), field)
        body["context"]["base_revision"] = 0
        before = self.domain_digest()
        response = self.post(
            self.client_owner, self.route() + "/conflicts/preview", body
        )
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["base_source"], "client_supplied_reference")
        self.assertEqual(data["current_revision"], draft["revision"])
        self.assertEqual((data["requested_rows"], data["returned_rows"]), (1, 1))
        cell = data["rows"][0]["cells"][0]
        self.assertEqual(
            (cell["base"], cell["current"], cell["proposed"]),
            ("client reference", current, "QA proposed"),
        )
        self.assert_domain_unchanged(before)

    def test_deleted_new_collision_missing_and_protected_are_read_only(self):
        draft = self.draft()
        self.add_row(draft, matrix_rows()[0])
        row = DraftRow.objects.get(draft_id=draft["id"])
        period = next(
            field["id"]
            for field in draft["schema"]["fields"]
            if field["source_name"] == PERIOD_FIELD
        )
        cases = (
            ("update", str(uuid.uuid4()), "deleted"),
            ("create", str(uuid.uuid4()), "new"),
            ("create", str(row.row_id), "new_id_collision"),
        )
        before = self.domain_digest()
        for action, identifier, expected in cases:
            response = self.post(
                self.client_owner,
                self.route() + "/conflicts/preview",
                self.body(draft, identifier, action=action),
            )
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["rows"][0]["state"], expected)
        for field, expected in ((str(uuid.uuid4()), "missing"), (period, "protected")):
            response = self.post(
                self.client_owner,
                self.route() + "/conflicts/preview",
                self.body(draft, str(row.row_id), field),
            )
            self.assertEqual(response.status_code, 200)
            self.assertEqual(
                response.json()["rows"][0]["cells"][0]["field_state"], expected
            )
        self.assert_domain_unchanged(before)

    def test_rows_bytes_duplicates_csrf_and_revocation_have_no_effects(self):
        draft = self.draft()
        body = self.body(draft, action="create")
        before = self.domain_digest()
        duplicate = {**body, "changes": body["changes"] * 2}
        self.assertEqual(
            self.post(
                self.client_owner, self.route() + "/conflicts/preview", duplicate
            ).status_code,
            400,
        )
        maximum = {
            **body,
            "changes": [
                {**body["changes"][0], "row_id": str(uuid.uuid4())} for _ in range(500)
            ],
        }
        response = self.post(
            self.client_owner, self.route() + "/conflicts/preview", maximum
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["returned_rows"], 500)
        self.assertEqual(
            self.post(
                self.client_owner,
                self.route() + "/conflicts/preview",
                {
                    **maximum,
                    "changes": maximum["changes"] + [self.body(draft)["changes"][0]],
                },
            ).status_code,
            400,
        )
        oversized = {
            **body,
            "changes": [
                {
                    **body["changes"][0],
                    "row_id": str(uuid.uuid4()),
                    "cells": [
                        {
                            **body["changes"][0]["cells"][0],
                            "base": "á" * 16384,
                            "proposed": "á" * 16384,
                        }
                    ],
                }
                for _ in range(40)
            ],
        }
        self.assertGreater(
            len(json.dumps(oversized, ensure_ascii=False).encode()), 2 * 1024 * 1024
        )
        self.assertEqual(
            self.post(
                self.client_owner, self.route() + "/conflicts/preview", oversized
            ).status_code,
            413,
        )
        self.assertEqual(
            self.client_owner.post(
                "/api/v1" + self.route() + "/conflicts/preview",
                body,
                content_type="application/json",
            ).status_code,
            403,
        )
        self.assert_domain_unchanged(before)
        outsider = self.new_client(self.outsider)
        self.assertEqual(
            self.post(outsider, self.route() + "/conflicts/preview", body).status_code,
            404,
        )
        Grant.objects.filter(
            user=self.reader, resource=self.mu.resource, capability="masters.read"
        ).delete()
        before = self.domain_digest()
        self.assertIn(
            self.post(
                self.client_owner, self.route() + "/conflicts/preview", body
            ).status_code,
            (403, 404),
        )
        self.assert_domain_unchanged(before)


class ImportObservationsIncrementAcceptance(IncrementFixture, TransactionTestCase):
    def test_report_over_observation_limit_fails_without_partial_artifact(self):
        from operations import services

        draft = self.draft()
        # Within the existing 30000-row/16MiB input bounds: duplicate key plus
        # five blank-key observations per row exceeds the separate report cap.
        rows = [
            {**{field: "" for field in MU_KEY_FIELDS}, PERIOD_FIELD: "202610"}
            for _ in range(20000)
        ]
        preview = self.upload_preview(draft, rows, (*MU_KEY_FIELDS, PERIOD_FIELD))
        path = self.draft_path(draft) + f"/imports/{preview['id']}"
        observed = self.observations(preview, path)
        self.assertEqual(observed.status_code, 200)
        self.assertGreater(observed.json()["count"], 100000)
        before = digest(list(ImportRow.objects.order_by("pk").values()))
        response = self.post(
            self.client_owner,
            path + "/diagnostics/report-jobs",
            {
                "request_id": str(uuid.uuid4()),
                "expected_revision": preview["revision"],
                "expected_draft_revision": preview["draft_revision"],
            },
        )
        self.assertEqual(response.status_code, 202)
        job_id = response.json()["job"]["id"]
        self.assertTrue(services.process_once())
        job = self.get_json(f"/jobs/{job_id}")["job"]
        self.assertEqual(job["status"], "failed")
        self.assertIsNone(job["result"])
        self.assertEqual(job["error"]["code"], "service_unavailable")
        self.assertFalse(
            JobArtifact.objects.filter(job_id=job_id, kind="export").exists()
        )
        self.assertEqual(
            self.client_owner.get(f"/api/v1/jobs/{job_id}/download").status_code, 409
        )
        self.assertEqual(
            before, digest(list(ImportRow.objects.order_by("pk").values()))
        )

    def test_zero_observations_produces_header_report_without_cell_values(self):
        from operations import services

        _, preview, path = self.staging(1)
        observed = self.observations(preview, path)
        self.assertEqual(observed.status_code, 200)
        self.assertEqual(observed.json()["count"], 0)
        self.assertIsNone(observed.json()["first_issue"])
        response = self.post(
            self.client_owner,
            path + "/diagnostics/report-jobs",
            {
                "request_id": str(uuid.uuid4()),
                "expected_revision": preview["revision"],
                "expected_draft_revision": preview["draft_revision"],
            },
        )
        self.assertEqual(response.status_code, 202)
        job_id = response.json()["job"]["id"]
        self.assertTrue(services.process_once())
        self.assertEqual(self.get_json(f"/jobs/{job_id}")["job"]["status"], "succeeded")
        response = self.client_owner.get(f"/api/v1/jobs/{job_id}/download")
        self.assertEqual(response.status_code, 200)
        book = load_workbook(io.BytesIO(response.content), data_only=False)
        try:
            self.assertTrue(any(sheet.max_row for sheet in book))
            identifiers = {
                str(value)
                for value in ImportRow.objects.filter(
                    preview_id=preview["id"]
                ).values_list("row_id", flat=True)
            }
            cells = {
                str(cell.value)
                for sheet in book
                for row in sheet
                for cell in row
                if cell.value is not None
            }
            self.assertFalse(cells & identifiers)
        finally:
            book.close()

    def test_retired_rows_leave_originals_but_not_diagnostic_count(self):
        draft, preview, path = self.staging(3)
        before = self.observations(preview, path).json()
        row = (
            ImportRow.objects.filter(preview_id=preview["id"])
            .order_by("source_row")
            .first()
        )
        originals = digest(
            list(ImportRow.objects.order_by("pk").values("row_id", "original_values"))
        )
        response = self.post(
            self.client_owner,
            path + f"/rows/{row.row_id}",
            {
                "expected_revision": preview["revision"],
                "expected_draft_revision": draft["revision"],
            },
            method="delete",
        )
        self.assertEqual(response.status_code, 200)
        revised = response.json()
        self.assertEqual(self.observations(preview, path).status_code, 409)
        response = self.observations(revised, path)
        self.assertEqual(response.status_code, 200)
        after = response.json()
        self.assertLess(after["count"], before["count"])
        self.assertNotIn(str(row.row_id), {item["row_id"] for item in after["results"]})
        self.assertEqual(ImportRow.objects.filter(preview_id=preview["id"]).count(), 3)
        row.refresh_from_db()
        self.assertTrue(row.retired)
        self.assertEqual(
            originals,
            digest(
                list(
                    ImportRow.objects.order_by("pk").values("row_id", "original_values")
                )
            ),
        )

    def test_complete_pages_beyond_legacy_sample_preserve_staging_and_original(self):
        _, preview, path = self.staging()
        before = self.domain_digest()
        results = []
        first = self.observations(preview, path)
        self.assertEqual(first.status_code, 200)
        data = first.json()
        self.assertGreater(data["count"], 100)
        count = data["count"]
        for page in range(1, (count + 49) // 50 + 1):
            response = self.observations(preview, path, page=page)
            self.assertEqual(response.status_code, 200)
            current = response.json()
            self.assertEqual(
                (current["revision"], current["draft_revision"], current["count"]),
                (preview["revision"], preview["draft_revision"], count),
            )
            self.assertLessEqual(len(current["results"]), 50)
            results.extend(current["results"])
        self.assertEqual(len(results), count)
        self.assertEqual(
            len({(item["row_id"], item["field_id"], item["code"]) for item in results}),
            count,
        )
        self.assertEqual(data["first_issue"], results[0])
        self.assertEqual(
            results,
            sorted(
                results,
                key=lambda item: (
                    item["row_position"],
                    item["column_number"] or 0,
                    item["code"],
                    item["field_id"] or "",
                ),
            ),
        )
        row_ids = {
            str(identifier)
            for identifier in ImportRow.objects.filter(
                preview_id=preview["id"], retired=False
            ).values_list("row_id", flat=True)
        }
        for item in results:
            self.assertEqual(
                set(item),
                {
                    "code",
                    "severity",
                    "row_id",
                    "row_position",
                    "source_row_number",
                    "field_id",
                    "column_number",
                },
            )
            self.assertIn(item["row_id"], row_ids)
            self.assertGreaterEqual(item["row_position"], 1)
        self.assert_domain_unchanged(before)

    def test_exact_both_revisions_filters_owner_and_no_writes(self):
        _, preview, path = self.staging(3)
        outsider = self.new_client(self.outsider)
        before = self.domain_digest()
        for extra, expected in (
            ({"expected_revision": preview["revision"] + 1}, 409),
            ({"expected_draft_revision": preview["draft_revision"] + 1}, 409),
            ({"severity": "secret"}, 400),
            ({"page": "9" * 400}, 400),
        ):
            self.assertEqual(
                self.observations(preview, path, **extra).status_code, expected
            )
        warning = self.observations(preview, path, severity="warning")
        self.assertEqual(warning.status_code, 200)
        self.assertTrue(
            all(item["severity"] == "warning" for item in warning.json()["results"])
        )
        query = urlencode(
            {
                "expected_revision": preview["revision"],
                "expected_draft_revision": preview["draft_revision"],
            }
        )
        self.assertEqual(
            outsider.get("/api/v1" + path + "/diagnostics?" + query).status_code,
            404,
        )
        self.assertEqual(
            self.client_owner.get(
                "/api/v1" + path + "/diagnostics?" + query + "&page=1&page=2"
            ).status_code,
            400,
        )
        self.assert_domain_unchanged(before)

    def test_report_permission_and_replay_reauthorize_without_extra_job(self):
        _, preview, path = self.staging(3)
        payload = {
            "request_id": str(uuid.uuid4()),
            "expected_revision": preview["revision"],
            "expected_draft_revision": preview["draft_revision"],
        }
        endpoint = path + "/diagnostics/report-jobs"
        response = self.post(self.client_owner, endpoint, payload)
        self.assertEqual(response.status_code, 202)
        job_id = response.json()["job"]["id"]
        self.assertEqual(
            self.post(self.client_owner, endpoint, payload).json()["job"]["id"], job_id
        )
        self.assertEqual(OperationJob.objects.count(), 1)
        Grant.objects.filter(
            user=self.reader, resource=self.mu.resource, capability="masters.export"
        ).delete()
        before = self.domain_digest()
        self.assertIn(
            self.post(self.client_owner, endpoint, payload).status_code, (403, 404)
        )
        self.assertEqual(
            self.client_owner.get(f"/api/v1/jobs/{job_id}/download").status_code, 404
        )
        self.assert_domain_unchanged(before)

    def test_report_worker_xlsx_contains_all_observations_and_keeps_staging(self):
        from operations import services

        draft, preview, path = self.staging()
        response = self.observations(preview, path)
        self.assertEqual(response.status_code, 200)
        count = response.json()["count"]
        preview_before = digest(list(ImportPreview.objects.values()))
        rows_before = digest(list(ImportRow.objects.order_by("pk").values()))
        drafts_before = digest(list(Draft.objects.values()))
        versions_before = digest(list(Version.objects.values()))
        response = self.post(
            self.client_owner,
            path + "/diagnostics/report-jobs",
            {
                "request_id": str(uuid.uuid4()),
                "expected_revision": preview["revision"],
                "expected_draft_revision": draft["revision"],
            },
        )
        self.assertEqual(response.status_code, 202)
        job_id = response.json()["job"]["id"]
        self.assertTrue(services.process_once())
        job = self.get_json(f"/jobs/{job_id}")["job"]
        self.assertEqual(job["status"], "succeeded")
        self.assertEqual(set(job["result"]), {"download_url", "expires_at"})
        listed = self.get_json("/jobs")["results"]
        self.assertEqual(
            next(item["purpose"] for item in listed if item["job"]["id"] == job_id),
            "diagnostics",
        )
        download = self.client_owner.get(f"/api/v1/jobs/{job_id}/download")
        self.assertEqual(download.status_code, 200)
        self.assertIn("no-store", download.headers["Cache-Control"])
        book = load_workbook(io.BytesIO(download.content), data_only=False)
        try:
            # Workbook labels/column positions are presentation, not a second wire.
            # Locate by the actual stable row IDs: every observation must occur once.
            row_ids = {
                str(row_id)
                for row_id in ImportRow.objects.filter(
                    preview_id=preview["id"]
                ).values_list("row_id", flat=True)
            }
            found = [
                row
                for sheet in book
                for row in sheet.iter_rows()
                if any(str(cell.value) in row_ids for cell in row)
            ]
            self.assertEqual(len(found), count)
            self.assertTrue(
                all(
                    cell.data_type != "f"
                    for sheet in book
                    for row in sheet
                    for cell in row
                )
            )
            private_values = {
                value
                for row in ImportRow.objects.filter(preview_id=preview["id"])
                for value in row.values.values()
                if value
            }
            exported = {
                str(cell.value)
                for sheet in book
                for row in sheet
                for cell in row
                if cell.value is not None
            }
            self.assertFalse(private_values & exported)
        finally:
            book.close()
        self.assertEqual(preview_before, digest(list(ImportPreview.objects.values())))
        self.assertEqual(
            rows_before, digest(list(ImportRow.objects.order_by("pk").values()))
        )
        self.assertEqual(drafts_before, digest(list(Draft.objects.values())))
        self.assertEqual(versions_before, digest(list(Version.objects.values())))


class IncrementLegacyMigrationAcceptance(IncrementFixture, TransactionTestCase):
    def legacy_tables(self, columns=None):
        result = {}
        with connection.cursor() as cursor:
            tables = sorted(columns or connection.introspection.table_names(cursor))
            for table in tables:
                names = (
                    columns[table]["columns"]
                    if columns
                    else [
                        item.name
                        for item in connection.introspection.get_table_description(
                            cursor, table
                        )
                    ]
                )
                quoted = ",".join(connection.ops.quote_name(name) for name in names)
                cursor.execute(
                    f"SELECT {quoted} FROM {connection.ops.quote_name(table)}"
                )
                hashes = sorted(
                    hashlib.sha256(
                        json.dumps(row, default=str, sort_keys=True).encode()
                    ).hexdigest()
                    for row in cursor.fetchall()
                )
                result[table] = {"columns": names, "rows": hashes}
        return result

    def test_0007_and_0002_keep_all_legacy_tables_unknown_provenance_and_trigger(self):
        from maestras.models import QualityRuleSnapshot
        from operations.models import JobOwnerTurn, JobScheduler

        historical = self.draft()
        self.add_row(historical, matrix_rows()[0])
        published, _, _ = self.publish(historical)
        self.assertEqual(published.status_code, 200)
        staged_draft, _, _ = self.staging(3)
        self.terminal_export_receipt(staged_draft)
        private_before = {
            str(path.relative_to(self.private_storage.name)): hashlib.sha256(
                path.read_bytes()
            ).hexdigest()
            for path in Path(self.private_storage.name).rglob("*")
            if path.is_file()
        }
        executor = MigrationExecutor(connection)
        latest = executor.loader.graph.leaf_nodes()
        old = [
            ("access", "0013_mail_transport_intent"),
            ("maestras", "0006_plural_responsibilities"),
            (
                "notifications",
                "0004_inboxchange_inboxstate_notificationoutbox_and_more",
            ),
            ("operations", "0001_initial"),
        ]
        try:
            executor.migrate(old)
            before = self.legacy_tables()
            # Workloads is independent of these historical migrations and
            # remains installed; preserve its three tables as well.
            self.assertEqual(len(before), 45)
            self.assertTrue(
                {
                    "workloads_pretemporalload",
                    "workloads_pretemporalrow",
                    "workloads_workloadbatch",
                }
                <= set(before)
            )
            MigrationExecutor(connection).migrate(latest)
            after = self.legacy_tables(before)
            for table, expected in before.items():
                if table == "django_migrations":
                    self.assertTrue(
                        set(expected["rows"]).issubset(after[table]["rows"])
                    )
                else:
                    self.assertEqual(digest(after[table]), digest(expected), table)
            self.assertFalse(Draft.objects.exclude(quality_snapshot=None).exists())
            self.assertFalse(
                ImportPreview.objects.exclude(quality_snapshot=None).exists()
            )
            self.assertFalse(Version.objects.exclude(quality_snapshot=None).exists())
            self.assertEqual(QualityRuleSnapshot.objects.count(), 0)
            self.assertEqual(JobOwnerTurn.objects.count(), 0)
            self.assertEqual(JobScheduler.objects.count(), 0)
            snapshot = QualityRuleSnapshot.objects.create(
                master=self.mu, fingerprint="f" * 64, rules={}
            )
            for operation in (
                lambda: QualityRuleSnapshot.objects.filter(pk=snapshot.pk).update(
                    engine_version=2
                ),
                lambda: QualityRuleSnapshot.objects.filter(pk=snapshot.pk).delete(),
            ):
                with self.assertRaises(DatabaseError), transaction.atomic():
                    operation()
            snapshot.refresh_from_db()
            self.assertEqual(snapshot.engine_version, 1)
            private_after = {
                str(path.relative_to(self.private_storage.name)): hashlib.sha256(
                    path.read_bytes()
                ).hexdigest()
                for path in Path(self.private_storage.name).rglob("*")
                if path.is_file()
            }
            self.assertEqual(private_before, private_after)
        finally:
            MigrationExecutor(connection).migrate(latest)
