"""Atomic delta commits, retry identity and editable local staging rows."""

import io
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from unittest.mock import patch
from uuid import UUID, uuid4

from django.db import close_old_connections, connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase, override_settings
from jsonschema import Draft202012Validator, FormatChecker
from openpyxl import load_workbook

from access import clock
from access.context import OperationContext
from access.contracts import contract
from access.errors import AccessError
from access.models import AuditEvent, Grant, User
from maestras import batch_services, draft_services, import_services
from maestras.models import Draft, ImportRow, RowBatchReceipt, Version
from maestras.publication_services import publish_draft
from tests import test_maestras as fixtures


@override_settings(ALLOWED_HOSTS=["testserver"])
class MasterBatchTests(TransactionTestCase):
    def setUp(self):
        fixtures.MasterTests.setUp(self)

    def body(self, *, updates=None, creates=None, revision=None, request_id=None):
        return {
            "request_id": str(request_id or uuid4()),
            "expected_revision": self.draft.revision if revision is None else revision,
            "updates": updates or [],
            "creates": creates or [],
        }

    def row(self, key, *, row_id=None, extra="Synthetic cell"):
        return {
            "id": str(row_id or uuid4()),
            "values": {self.fields[0]["id"]: key, self.fields[2]["id"]: extra},
        }

    def commit(self, data):
        return batch_services.batch_draft(self.context, self.master.pk, self.draft.pk, data)

    def seed(self):
        self.commit(self.body(creates=[self.row("KEY-A"), self.row("KEY-B")]))
        self.draft.refresh_from_db()
        return list(self.draft.rows.order_by("row_id"))

    def preview(self):
        content = fixtures.MasterTests.csv(self, [["KEY-A", "202610", "Synthetic original"]])
        return import_services.create_preview(
            self.context,
            self.master.pk,
            self.draft.pk,
            {"expected_revision": self.draft.revision, "mode": "replace"},
            content=content,
            file_format="csv",
        )

    def stage(self, preview, data):
        return batch_services.batch_import(
            self.context,
            self.master.pk,
            self.draft.pk,
            preview.pk,
            {**data, "expected_draft_revision": self.draft.revision},
        )

    def snapshot(self):
        return (
            list(self.draft.rows.order_by("pk").values()),
            Draft.objects.values().get(pk=self.draft.pk),
            list(RowBatchReceipt.objects.order_by("request_id").values()),
        )

    def test_changed_multiple_cells_create_retry_stamps_once_and_no_values_in_receipt_audit(self):
        changes = [self.row("KEY-A", extra="Synthetic marker never audit")]
        data = self.body(creates=changes)
        with patch("maestras.batch_services.diagnose", wraps=batch_services.diagnose) as check:
            first = self.commit(data)
            check.assert_called_once()
        self.assertEqual(first, self.commit(data))
        self.draft.refresh_from_db()
        self.assertEqual(self.draft.revision, 1)
        self.assertIsNone(self.draft.validated_revision)
        self.assertEqual(self.draft.updated_by_id, self.user.pk)
        self.assertGreaterEqual(self.draft.updated_at, self.draft.created_at)
        self.assertEqual(self.draft.rows.count(), 1)
        self.assertEqual(
            AuditEvent.objects.filter(action="master.rows.batch", outcome="success").count(), 1
        )
        captured = json.dumps(
            [list(RowBatchReceipt.objects.values()), list(AuditEvent.objects.values())], default=str
        )
        self.assertNotIn("Synthetic marker never audit", captured)
        changed = self.body(
            updates=[self.row("KEY-B", row_id=changes[0]["id"], extra="Updated second column")]
        )
        self.commit(changed)
        row = self.draft.rows.get()
        self.assertEqual(row.values[self.fields[0]["id"]], "KEY-B")
        self.assertEqual(row.values[self.fields[1]["id"]], "202610")
        self.assertEqual(row.values[self.fields[2]["id"]], "Updated second column")
        # Old receipt stays exact after a newer successful commit.
        self.assertEqual(first, self.commit(data))

    def test_key_swap_preserves_database_and_public_row_identity_with_one_revision(self):
        a, b = self.seed()
        ids = {row.row_id: row.pk for row in (a, b)}
        changes = [
            self.row(b.values[self.fields[0]["id"]], row_id=a.row_id),
            self.row(a.values[self.fields[0]["id"]], row_id=b.row_id),
        ]
        result = self.commit(self.body(updates=changes))
        self.assertEqual(result["draft_revision"], 2)
        self.assertEqual({row.row_id: row.pk for row in self.draft.rows.all()}, ids)
        a.refresh_from_db()
        b.refresh_from_db()
        self.assertEqual(a.values[self.fields[0]["id"]], changes[0]["values"][self.fields[0]["id"]])
        self.assertNotEqual(a.key_hash, b.key_hash)

    def test_insertion_order_survives_batch_append_edits_export_publication_copy_and_import(self):
        ids = [
            UUID("ffffffff-ffff-4fff-8fff-ffffffffffff"),
            UUID("88888888-8888-4888-8888-888888888888"),
            UUID("00000000-0000-4000-8000-000000000001"),
        ]
        self.commit(
            self.body(creates=[self.row("FIRST", row_id=ids[0]), self.row("SECOND", row_id=ids[1])])
        )
        self.draft.refresh_from_db()
        initial_pks = {row.row_id: row.pk for row in self.draft.rows.all()}
        self.commit(
            self.body(
                updates=[self.row("FIRST", row_id=ids[0], extra="Edited cell")],
                creates=[self.row("THIRD", row_id=ids[2])],
            )
        )
        self.draft.refresh_from_db()

        def assert_rows(url, expected):
            response = self.client.get(url)
            self.assertEqual(response.status_code, 200, response.content)
            self.assertEqual(
                [row["id"] for row in response.json()["results"]], [str(pk) for pk in expected]
            )

        def assert_export(url, expected):
            response = self.client.get(url)
            self.assertEqual(response.status_code, 200)
            workbook = load_workbook(io.BytesIO(response.content), read_only=True)
            self.assertEqual(
                [row[0] for row in workbook["Datos"].iter_rows(min_row=2, values_only=True)],
                expected,
            )
            workbook.close()

        assert_rows(self.prefix + "/rows", ids)
        self.assertTrue(
            all(self.draft.rows.get(row_id=pk).pk == value for pk, value in initial_pks.items())
        )
        assert_export(self.prefix + "/export", ["FIRST", "SECOND", "THIRD"])
        self.draft, _ = draft_services.validate_draft(
            self.context, self.master.pk, self.draft.pk, {"expected_revision": self.draft.revision}
        )
        version = publish_draft(
            self.context,
            self.master.pk,
            self.draft.pk,
            {
                "expected_revision": self.draft.revision,
                "period": self.draft.period,
                "request_id": str(uuid4()),
                "reason": "Synthetic order publication",
            },
        )
        version_url = f"/api/v1/masters/{self.master.pk}/versions/{version.pk}"
        assert_rows(version_url + "/rows", ids)
        assert_export(version_url + "/export", ["FIRST", "SECOND", "THIRD"])
        self.master.refresh_from_db()
        self.draft = draft_services.create_draft(
            self.context,
            self.master.pk,
            {
                "expected_revision": self.master.revision,
                "period": "2026-11",
                "base_version_id": str(version.pk),
            },
        )
        copied = f"/api/v1/masters/{self.master.pk}/drafts/{self.draft.pk}"
        assert_rows(copied + "/rows", ids)
        content = fixtures.MasterTests.csv(
            self, [["IMPORT-FIRST", "202611", "first"], ["IMPORT-SECOND", "202611", "second"]]
        )
        preview = import_services.create_preview(
            self.context,
            self.master.pk,
            self.draft.pk,
            {"expected_revision": 0, "mode": "replace"},
            content=content,
            file_format="csv",
        )
        records = list(preview.rows.order_by("source_row"))
        # Synthetic staging whose physical insertion order differs from source order.
        preview.rows.all().delete()
        for row, row_id in zip(records, ids[:2], strict=True):
            row.pk = None
            row.row_id = row_id
        ImportRow.objects.bulk_create(list(reversed(records)))
        staged = self.stage(
            preview, self.body(revision=0, creates=[self.row("IMPORT-THIRD", row_id=ids[2])])
        )
        import_services.confirm_preview(
            self.context,
            self.master.pk,
            self.draft.pk,
            preview.pk,
            {
                "expected_revision": staged["revision"],
                "expected_draft_revision": 0,
                "confirm_replace": True,
                "request_id": str(uuid4()),
            },
        )
        assert_rows(copied + "/rows", ids)
        assert_export(copied + "/export", ["IMPORT-FIRST", "IMPORT-SECOND", "IMPORT-THIRD"])
        assert_rows(version_url + "/rows", ids)
        assert_export(version_url + "/export", ["FIRST", "SECOND", "THIRD"])

    def test_invalid_final_duplicates_unknown_row_and_invalid_field_roll_back_whole_batch(self):
        rows = self.seed()
        before = self.snapshot()
        for index, body in enumerate(
            (
                self.body(
                    updates=[self.row("KEY-NEW", row_id=rows[0].row_id)],
                    creates=[self.row("KEY-NEW")],
                ),
                self.body(
                    updates=[
                        self.row("KEY-NEW", row_id=rows[0].row_id),
                        self.row("UNKNOWN", row_id=uuid4()),
                    ]
                ),
                self.body(
                    updates=[self.row("KEY-NEW", row_id=rows[0].row_id)],
                    creates=[{"id": str(uuid4()), "values": {str(uuid4()): "Invalid field"}}],
                ),
                self.body(creates=[self.row("REPLACE", row_id=rows[0].row_id)]),
            )
        ):
            with self.assertRaises(AccessError) as error:
                self.commit(body)
            self.assertEqual(error.exception.status, (400, 404, 400, 409)[index])
            if index == 0:
                self.assertEqual(error.exception.code, "validation_error")
                self.assertIn("corrige", error.exception.message)
            self.assertEqual(self.snapshot(), before)

    def test_audit_failure_reverts_temporary_hashes_new_rows_receipt_and_revision(self):
        rows = self.seed()
        before = self.snapshot()
        data = self.body(
            updates=[self.row("KEY-NEW", row_id=rows[0].row_id)], creates=[self.row("KEY-C")]
        )
        with patch(
            "maestras.batch_services.record_event",
            side_effect=RuntimeError("Synthetic audit failure"),
        ):
            with self.assertRaises(RuntimeError):
                self.commit(data)
        self.assertEqual(self.snapshot(), before)

    def test_retry_different_body_actor_or_document_conflicts_and_revocation_denies_replay(self):
        data = self.body(creates=[self.row("KEY-A")])
        self.commit(data)
        with self.assertRaises(AccessError) as error:
            self.commit({**data, "creates": [self.row("CHANGED")]})
        self.assertEqual(error.exception.status, 409)
        other = User.objects.create_user(
            "batch-other@tfm.test",
            scope=self.scope,
            status="active",
            display_name="Synthetic other",
        )
        for cap in ("read", "edit"):
            Grant.objects.create(
                user=other,
                scope=self.scope,
                resource=self.master.resource,
                capability="masters." + cap,
                granted_by=self.user,
            )
        with self.assertRaises(AccessError) as error:
            batch_services.batch_draft(
                OperationContext(other.pk, other.session_epoch, uuid4()),
                self.master.pk,
                self.draft.pk,
                data,
            )
        self.assertEqual(error.exception.status, 409)
        self.master.refresh_from_db()
        another = draft_services.create_draft(
            self.context,
            self.master.pk,
            {"expected_revision": self.master.revision, "period": "2026-11"},
        )
        with self.assertRaises(AccessError) as error:
            batch_services.batch_draft(self.context, self.master.pk, another.pk, data)
        self.assertEqual(error.exception.status, 409)
        Grant.objects.filter(user=self.user, capability="masters.edit").update(
            revoked_at=clock.now()
        )
        with self.assertRaises(AccessError) as error:
            self.commit(data)
        self.assertEqual(error.exception.status, 404)
        self.assertEqual(self.draft.rows.count(), 1)

    def test_concurrent_identical_retry_once_and_different_cas_one_winner(self):
        def concurrent(bodies):
            barrier = Barrier(2, timeout=10)

            def run(data):
                close_old_connections()
                try:
                    barrier.wait()
                    return self.commit(data)
                except AccessError as error:
                    return error.code
                finally:
                    close_old_connections()

            with ThreadPoolExecutor(max_workers=2) as pool:
                return [f.result(timeout=20) for f in [pool.submit(run, body) for body in bodies]]

        data = self.body(creates=[self.row("KEY-A")])
        a, b = concurrent([data, data])
        self.assertEqual(a, b)
        self.assertEqual(self.draft.rows.count(), 1)
        self.draft.refresh_from_db()
        a, b = concurrent(
            [self.body(creates=[self.row("KEY-B")]), self.body(creates=[self.row("KEY-C")])]
        )
        self.assertEqual(sum(value == "conflict" for value in (a, b)), 1)
        self.draft.refresh_from_db()
        self.assertEqual(self.draft.revision, 2)
        self.assertEqual(self.draft.rows.count(), 2)

    def test_staging_added_duplicate_stays_editable_diagnostics_once_and_originals_unchanged(self):
        preview = self.preview()
        original_bytes = Path(preview.original_path).read_bytes()
        original = preview.rows.get()
        new = self.row("KEY-A")
        data = self.body(revision=preview.revision, creates=[new])
        with patch(
            "maestras.batch_services.refresh_preview", wraps=batch_services.refresh_preview
        ) as check:
            result = self.stage(preview, data)
            check.assert_called_once()
        self.assertFalse(result["can_confirm"])
        self.assertEqual(result, self.stage(preview, data))
        preview.refresh_from_db()
        self.assertEqual(preview.revision, 1)
        self.draft.refresh_from_db()
        self.assertEqual(self.draft.revision, 0)
        self.assertFalse(self.draft.rows.exists())
        original.refresh_from_db()
        self.assertEqual(original.original_values, original.values)
        added = preview.rows.get(row_id=new["id"])
        self.assertTrue(added.locally_created)
        self.assertEqual(added.original_values, {})
        from maestras.representations import import_row

        self.assertIsNone(import_row(added, self.fields)["source_row_number"])
        self.assertEqual(import_row(original, self.fields)["source_row_number"], 2)
        with self.assertRaises(AccessError):
            import_services.confirm_preview(
                self.context,
                self.master.pk,
                self.draft.pk,
                preview.pk,
                {
                    "expected_revision": 1,
                    "expected_draft_revision": 0,
                    "confirm_replace": True,
                    "request_id": str(uuid4()),
                },
            )
        fixed = self.stage(
            preview, self.body(revision=1, updates=[self.row("KEY-B", row_id=added.row_id)])
        )
        self.assertTrue(fixed["can_confirm"])
        preview.refresh_from_db()
        import_services.confirm_preview(
            self.context,
            self.master.pk,
            self.draft.pk,
            preview.pk,
            {
                "expected_revision": 2,
                "expected_draft_revision": 0,
                "confirm_replace": True,
                "request_id": str(uuid4()),
            },
        )
        self.assertEqual(self.draft.rows.count(), 2)
        self.assertEqual(Path(preview.original_path).read_bytes(), original_bytes)

    def test_staging_rejects_stale_draft_permission_missing_and_bad_later_row_atomically(self):
        preview = self.preview()
        data = self.body(revision=0, creates=[self.row("KEY-B")])
        with self.assertRaises(AccessError):
            batch_services.batch_import(
                self.context,
                self.master.pk,
                self.draft.pk,
                preview.pk,
                {**data, "expected_draft_revision": 99},
            )
        bad = self.body(
            revision=0,
            updates=[
                {"id": str(preview.rows.get().row_id), "values": {self.fields[2]["id"]: "Changed"}}
            ],
            creates=[{"id": str(uuid4()), "values": {self.fields[1]["id"]: "202611"}}],
        )
        with self.assertRaises(AccessError):
            self.stage(preview, bad)
        self.assertEqual(preview.rows.get().values[self.fields[2]["id"]], "Synthetic original")
        self.assertFalse(RowBatchReceipt.objects.exists())
        Grant.objects.filter(user=self.user, capability="masters.edit").update(
            revoked_at=clock.now()
        )
        with self.assertRaises(AccessError):
            self.stage(preview, data)

    def test_publication_and_source_original_cannot_be_modified_through_batch(self):
        self.seed()
        self.draft, _ = draft_services.validate_draft(
            self.context, self.master.pk, self.draft.pk, {"expected_revision": self.draft.revision}
        )
        version = publish_draft(
            self.context,
            self.master.pk,
            self.draft.pk,
            {
                "expected_revision": self.draft.revision,
                "period": self.draft.period,
                "request_id": str(uuid4()),
                "reason": "Synthetic publish",
            },
        )
        before = list(version.rows.order_by("pk").values())
        with self.assertRaises(AccessError):
            self.commit(self.body(creates=[self.row("NO-WRITE")]))
        self.assertEqual(list(version.rows.order_by("pk").values()), before)
        self.assertEqual(Version.objects.count(), 1)

    def test_limits_zero_501_duplicate_ids_and_total_rows(self):
        row = self.row("KEY-A")
        for data in (
            self.body(),
            self.body(creates=[self.row(str(i)) for i in range(501)]),
            self.body(updates=[row], creates=[row]),
        ):
            with self.assertRaises(AccessError):
                self.commit(data)
        with patch("maestras.batch_services.MAX_ROWS", 1):
            with self.assertRaises(AccessError):
                self.commit(self.body(creates=[self.row("KEY-A"), self.row("KEY-B")]))
        self.assertFalse(self.draft.rows.exists())

    def test_http_draft_staging_response_schema_and_oversize_guard(self):
        body = self.body(creates=[self.row("KEY-A")])

        def post(url, data):
            return self.client.post(
                url,
                json.dumps(data),
                content_type="application/json",
                HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
            )

        url = self.prefix + "/rows/batch"
        response = post(url, body)
        self.assertEqual(response.status_code, 200, response.content)

        def validate(response, path):
            schema = contract()["paths"][path]["post"]["responses"]["200"]["content"][
                "application/json"
            ]["schema"]
            Draft202012Validator(
                {**schema, "components": contract()["components"]}, format_checker=FormatChecker()
            ).validate(response.json())

        validate(response, "/masters/{master_id}/drafts/{draft_id}/rows/batch")
        self.draft.refresh_from_db()
        preview = self.preview()
        response = post(
            self.prefix + f"/imports/{preview.pk}/rows/batch",
            {
                **self.body(revision=0, creates=[self.row("KEY-B")]),
                "expected_draft_revision": self.draft.revision,
            },
        )
        self.assertEqual(response.status_code, 200, response.content)
        validate(response, "/masters/{master_id}/drafts/{draft_id}/imports/{import_id}/rows/batch")
        response = self.client.post(
            url, b" " * (2 * 1024 * 1024 + 1), content_type="application/json"
        )
        self.assertEqual(response.status_code, 413)

    def test_additive_migration_keeps_original_import_rows_and_receipts_start_empty(self):
        preview = self.preview()
        before = list(
            preview.rows.values_list("id", "row_id", "values", "original_values", "source_row")
        )
        executor = MigrationExecutor(connection)
        latest = executor.loader.graph.leaf_nodes()
        old = [("maestras", "0004_source_draft_metadata")]
        executor.migrate(old)
        try:
            old_rows = (
                MigrationExecutor(connection)
                .loader.project_state(old)
                .apps.get_model("maestras", "ImportRow")
            )
            self.assertEqual(
                list(
                    old_rows.objects.filter(preview_id=preview.pk).values_list(
                        "id", "row_id", "values", "original_values", "source_row"
                    )
                ),
                before,
            )
            MigrationExecutor(connection).migrate(latest)
            from maestras.models import ImportRow

            self.assertFalse(ImportRow.objects.filter(locally_created=True).exists())
            self.assertFalse(RowBatchReceipt.objects.exists())
        finally:
            MigrationExecutor(connection).migrate(latest)
