"""Atomic staging copy keeps raw data, fresh validation and bounded database work."""

import csv
import io
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

from django.db import IntegrityError, close_old_connections, connection, transaction
from django.test import TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext

from access.errors import AccessError
from access.models import Grant
from maestras import import_services
from maestras.models import Draft, DraftRow, ImportPreview, ImportRow, MasterEvent
from maestras.validation import key_hash
from tests import test_csv_preparation as csv_fixtures
from tests import test_matriz_unica_required_keys as policy_fixtures


@override_settings(ALLOWED_HOSTS=["testserver"])
class ImportConfirmationTests(TransactionTestCase):
    data = csv_fixtures.CsvPreparationTests.data
    post = csv_fixtures.CsvPreparationTests.post
    setUp = policy_fixtures.MatrizUnicaPolicyTests.setUp

    def prepare(self, count=3):
        content = io.StringIO(newline="")
        writer = csv.writer(content)
        writer.writerow(policy_fixtures.HEADERS)
        for index in range(count):
            writer.writerow(
                [f"KEY-{index}", " M ", "SM", "SN", "E", "202609", "", 'é,"quoted"\nline']
            )
        response = self.post(content.getvalue().encode())
        self.assertEqual(response.status_code, 201, response.content)
        body = response.json()
        draft = Draft.objects.get(pk=body["draft"]["id"])
        preview = ImportPreview.objects.get(pk=body["import"]["id"])
        return draft, preview

    def confirmation(self, draft, preview):
        return {
            "expected_revision": preview.revision,
            "expected_draft_revision": draft.revision,
            "confirm_replace": True,
            "request_id": str(uuid4()),
        }

    def confirm(self, draft, preview, data):
        return import_services.confirm_preview(
            self.context, self.master.pk, draft.pk, preview.pk, data
        )

    def test_copy_preserves_order_identity_json_and_replay_without_rewriting_clean_diagnostics(
        self,
    ):
        draft, preview = self.prepare(503)
        rows = list(preview.rows.order_by("source_row", "pk"))
        rows[0].retired = True
        rows[0].save(update_fields=["retired"])
        rows[1].source_row = 1000
        rows[1].save(update_fields=["source_row"])
        expected = list(
            preview.rows.filter(retired=False)
            .order_by("source_row", "pk")
            .values_list("row_id", "values", "key_hash")
        )
        originals = list(preview.rows.order_by("pk").values_list("original_values", flat=True))
        data = self.confirmation(draft, preview)
        with CaptureQueriesContext(connection) as captured:
            confirmed, saved = self.confirm(draft, preview, data)
        self.assertEqual(
            list(saved.rows.order_by("pk").values_list("row_id", "values", "key_hash")), expected
        )
        self.assertEqual(saved.validation_summary["row_count"], 502)
        self.assertEqual(saved.validation_summary["error_count"], 0)
        self.assertEqual(saved.validation_summary["warning_count"], 0)
        self.assertEqual(confirmed.status, "confirmed")
        import_reads = [
            q["sql"]
            for q in captured
            if q["sql"].startswith("SELECT") and '"maestras_importrow"' in q["sql"]
        ]
        self.assertEqual(len(import_reads), 1)
        self.assertNotIn('"original_values"', import_reads[0])
        self.assertFalse(any(q["sql"].startswith('UPDATE "maestras_importrow"') for q in captured))
        self.assertEqual(
            list(preview.rows.order_by("pk").values_list("original_values", flat=True)), originals
        )
        replay, same = self.confirm(draft, preview, data)
        self.assertEqual(replay.pk, preview.pk)
        self.assertEqual(same.revision, saved.revision)
        self.assertEqual(same.rows.count(), 502)
        with self.assertRaises(AccessError):
            self.confirm(draft, preview, {**data, "request_id": str(uuid4())})

    def test_refresh_clears_stale_diagnostics_updates_changed_only_and_keeps_retired_history(self):
        _, preview = self.prepare()
        rows = list(preview.rows.order_by("source_row"))
        stale = [
            {
                "code": "blank_value",
                "severity": "warning",
                "row_ids": [],
                "field_ids": [],
                "count": 1,
            }
        ]
        rows[0].diagnostics = stale
        rows[0].save(update_fields=["diagnostics"])
        rows[1].values[self.fields[0]["id"]] = ""
        rows[1].key_hash = key_hash(self.fields, rows[1].values)
        rows[1].save(update_fields=["values", "key_hash"])
        rows[2].retired, rows[2].diagnostics = True, stale
        rows[2].save(update_fields=["retired", "diagnostics"])
        with (
            transaction.atomic(),
            patch.object(
                ImportRow.objects, "bulk_update", wraps=ImportRow.objects.bulk_update
            ) as update,
        ):
            import_services.refresh_preview(preview)
            self.assertEqual({row.pk for row in update.call_args.args[0]}, {rows[0].pk, rows[1].pk})
        for row in rows:
            row.refresh_from_db()
        self.assertEqual(rows[0].diagnostics, [])
        self.assertEqual(rows[1].diagnostics[0]["code"], "required_key_blank")
        self.assertEqual(rows[2].diagnostics, stale)
        self.assertEqual(rows[1].original_values[self.fields[0]["id"]], "KEY-1")
        with transaction.atomic(), CaptureQueriesContext(connection) as captured:
            import_services.refresh_preview(preview)
        self.assertFalse(any(q["sql"].startswith('UPDATE "maestras_importrow"') for q in captured))
        self.assertEqual(preview.summary["row_count"], 2)
        self.assertFalse(preview.summary["is_valid"])

    def test_count_mismatch_rolls_back_replacement_and_preview_changes(self):
        draft, preview = self.prepare()
        old = DraftRow.objects.create(
            draft=draft, values=self.values, key_hash=key_hash(self.fields, self.values)
        )
        before = preview.summary
        diagnose = import_services.diagnose_import_rows

        def changed_count(*args, **kwargs):
            summary, diagnostics = diagnose(*args, **kwargs)
            return {**summary, "row_count": summary["row_count"] + 1}, diagnostics

        with (
            patch.object(import_services, "diagnose_import_rows", side_effect=changed_count),
            self.assertRaises(AccessError) as error,
        ):
            self.confirm(draft, preview, self.confirmation(draft, preview))
        self.assertEqual(error.exception.code, "conflict")
        self.assertEqual(list(draft.rows.values_list("pk", flat=True)), [old.pk])
        preview.refresh_from_db()
        self.assertEqual(preview.summary, before)
        self.assertEqual(preview.status, "preview")
        self.assertIsNone(preview.confirm_request_id)

    def test_database_constraint_failure_keeps_prior_rows_and_no_confirmation_receipt(self):
        draft, preview = self.prepare(2)
        rows = list(preview.rows.order_by("source_row"))
        ImportRow.objects.filter(pk=rows[1].pk).update(key_hash=rows[0].key_hash)
        old = DraftRow.objects.create(
            draft=draft, values=self.values, key_hash=key_hash(self.fields, self.values)
        )
        with self.assertRaises(IntegrityError):
            self.confirm(draft, preview, self.confirmation(draft, preview))
        self.assertEqual(list(draft.rows.values_list("pk", flat=True)), [old.pk])
        preview.refresh_from_db()
        self.assertEqual(preview.status, "preview")
        self.assertIsNone(preview.confirm_request_id)

    def test_concurrent_same_request_copies_once_and_revoked_permission_denies_replay(self):
        draft, preview = self.prepare()
        data = self.confirmation(draft, preview)
        barrier = Barrier(2)

        def confirm():
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                result, saved = self.confirm(draft, preview, data)
                return result.pk, saved.revision
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            first, second = pool.submit(confirm), pool.submit(confirm)
            outcomes = [first.result(timeout=15), second.result(timeout=15)]
        self.assertEqual(outcomes[0], outcomes[1])
        self.assertEqual(draft.rows.count(), 3)
        self.assertEqual(
            MasterEvent.objects.filter(draft=draft, audit__action="master.import.confirm").count(),
            1,
        )
        Grant.objects.filter(user=self.user, capability="masters.import").delete()
        with self.assertRaises(AccessError):
            self.confirm(draft, preview, data)
        self.assertEqual(draft.rows.count(), 3)
