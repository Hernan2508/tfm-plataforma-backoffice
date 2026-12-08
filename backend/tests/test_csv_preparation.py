"""PostgreSQL preparation is atomic, retryable and creates no work for invalid CSV."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import close_old_connections
from django.test import Client, TransactionTestCase, override_settings

from access.errors import AccessError
from access.models import AuditEvent, Grant, User
from maestras import csv_preparation_services as services
from maestras import draft_services, import_services
from maestras.models import (
    Draft,
    DraftRow,
    ImportPreview,
    ImportRow,
    Maestra,
    MasterEvent,
    QualityRuleSnapshot,
    SchemaSnapshot,
    SourceFile,
    Version,
)
from operations.models import IdempotencyReceipt
from tests import test_master_source_reads as fixtures

HEADER = b"Back_Office_BA,Periodo,Extra,Item\n"
VALID = HEADER + b"SYNTHETIC-A,202609,example,001\n"


@override_settings(ALLOWED_HOSTS=["testserver"])
class CsvPreparationTests(TransactionTestCase):
    def setUp(self):
        fixtures.MasterSourceReadTests.setUp(self)
        self.url = f"/api/v1/masters/{self.master.pk}/csv-imports"

    def data(self):
        self.master.refresh_from_db()
        return {
            "expected_revision": self.master.revision,
            "period": "2026-09",
            "request_id": str(uuid4()),
        }

    def post(self, content=VALID, data=None, *, name="synthetic.csv"):
        return self.client.post(
            self.url,
            {
                **(data or self.data()),
                "file": SimpleUploadedFile(name, content, content_type="text/csv"),
            },
            HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
        )

    def snapshot(self):
        return [
            list(model.objects.order_by("pk").values())
            for model in (
                Maestra,
                SchemaSnapshot,
                QualityRuleSnapshot,
                SourceFile,
                Draft,
                DraftRow,
                ImportPreview,
                ImportRow,
                Version,
                MasterEvent,
                IdempotencyReceipt,
            )
        ] + [
            sorted(str(path) for path in Path(self.temp.name).rglob("*")),
            list(AuditEvent.objects.filter(outcome="success").order_by("pk").values()),
        ]

    def test_structural_errors_never_create_any_work_or_file(self):
        before = self.snapshot()
        for content in (
            b"",
            HEADER,
            HEADER + b"A,202609,\xff,001\n",
            b"Other,Periodo\nA,202609\n",
            b"Back_Office_BA;Periodo;Extra\nA;202609;x\n",
            HEADER + b"A,202609\n",
        ):
            with self.subTest(content_length=len(content)):
                response = self.post(content)
                self.assertEqual(response.status_code, 400, response.content)
                self.assertEqual(response.json()["code"], "validation_error")
                self.assertEqual(self.snapshot(), before)

    def test_duplicate_keys_and_period_errors_return_safe_coordinates_without_work(self):
        before = self.snapshot()
        for content, code in (
            (HEADER + b"PRIVATE-CELL,202609,x,001\nPRIVATE-CELL,202609,y,001\n", "duplicate_key"),
            (HEADER + b"PRIVATE-CELL,202608,x,001\n", "period_mismatch"),
        ):
            response = self.post(content)
            self.assertEqual(response.status_code, 200, response.content)
            body = response.json()
            self.assertEqual(body["status"], "rejected")
            self.assertFalse(body["summary"]["is_valid"])
            issue = next(item for item in body["diagnostics"] if item["code"] == code)
            self.assertIn(2, issue["row_numbers"])
            self.assertIn(
                "Periodo" if code == "period_mismatch" else "Back_Office_BA", issue["fields"]
            )
            self.assertNotIn("PRIVATE-CELL", str(body))
            self.assertNotIn("row_ids", str(body))
            self.assertNotIn("draft", body)
            self.assertEqual(self.snapshot(), before)

    def test_valid_csv_and_optional_blanks_create_review_without_publication_or_binary(self):
        paths = sorted(Path(self.temp.name).rglob("*"))
        for content, warnings in ((VALID, 0), (HEADER + b"SYNTHETIC-A,202609,,001\n", 0)):
            response = self.post(content)
            self.assertEqual(response.status_code, 201, response.content)
            result = response.json()
            self.assertEqual(result["status"], "ready")
            self.assertIn("schema", result["draft"])
            self.assertEqual(result["import"]["warning_count"], warnings)
            self.assertTrue(result["import"]["can_confirm"])
            preview = ImportPreview.objects.get(pk=result["import"]["id"])
            self.assertEqual(preview.rows.count(), 1)
            self.assertEqual(preview.rows.get().values, preview.rows.get().original_values)
            self.assertEqual(preview.original_path, "")
            self.assertEqual(preview.draft.rows.count(), 0)
        self.assertEqual(Version.objects.count(), 0)
        self.assertEqual(sorted(Path(self.temp.name).rglob("*")), paths)

    def test_retry_same_request_is_one_preparation_and_changed_payload_conflicts(self):
        data = self.data()
        first = self.post(data=data)
        before = self.snapshot()
        replay = self.post(data=data)
        self.assertEqual(replay.status_code, 201, replay.content)
        self.assertEqual(replay.json(), first.json())
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.post(VALID + b"B,202609,y,001\n", data).status_code, 409)
        self.assertEqual(Draft.objects.count(), 1)
        self.assertEqual(IdempotencyReceipt.objects.count(), 1)

    def test_reuse_rejected_keeps_existing_then_valid_invalidates_previous_preview(self):
        first = self.post().json()
        data = self.data() | {
            "draft_id": first["draft"]["id"],
            "expected_draft_revision": first["draft"]["revision"],
        }
        before = self.snapshot()
        rejected = self.post(HEADER + b"A,202608,x,001\n", data)
        self.assertEqual(rejected.json()["status"], "rejected")
        self.assertEqual(self.snapshot(), before)
        second = self.post(HEADER + b"B,202609,new,001\n", data)
        self.assertEqual(second.status_code, 201, second.content)
        self.assertEqual(second.json()["draft"]["id"], first["draft"]["id"])
        self.assertEqual(second.json()["draft"]["revision"], first["draft"]["revision"] + 1)
        self.assertEqual(Draft.objects.count(), 1)
        self.assertEqual(ImportPreview.objects.count(), 2)
        with self.assertRaises(AccessError) as caught:
            import_services.confirm_preview(
                self.context,
                self.master.pk,
                first["draft"]["id"],
                first["import"]["id"],
                {
                    "expected_revision": 0,
                    "expected_draft_revision": first["draft"]["revision"],
                    "request_id": str(uuid4()),
                    "confirm_replace": True,
                },
            )
        self.assertEqual(caught.exception.status, 409)
        self.assertEqual(DraftRow.objects.count(), 0)

    def test_fresh_permissions_session_and_csrf_are_required(self):
        for capability in ("masters.read", "masters.edit", "masters.import"):
            grant = Grant.objects.get(user=self.user, capability=capability)
            grant.delete()
            self.assertEqual(self.post().status_code, 404)
            grant.pk = None
            grant.save(force_insert=True)
        self.assertEqual(Client().post(self.url, {}).status_code, 403)
        self.assertEqual(self.client.post(self.url, {}).status_code, 403)
        self.user.session_epoch += 1
        self.user.save(update_fields=["session_epoch"])
        self.assertEqual(self.post().status_code, 403)
        self.assertEqual(Draft.objects.count(), 0)

    def test_foreign_populated_or_wrong_period_drafts_cannot_be_reused(self):
        first = self.post().json()
        draft = Draft.objects.get(pk=first["draft"]["id"])
        data = self.data() | {"draft_id": str(draft.pk), "expected_draft_revision": draft.revision}
        other = User.objects.create_user(
            "other-preparation@tfm.test", scope=self.scope, status="active"
        )
        draft.created_by = other
        draft.save(update_fields=["created_by"])
        self.assertEqual(self.post(data=data).status_code, 404)
        draft.created_by = self.user
        draft.save(update_fields=["created_by"])
        self.assertEqual(self.post(data=data | {"period": "2026-08"}).status_code, 409)
        key = next(field["id"] for field in draft.schema.fields if field["is_key"])
        draft_services.change_row(
            self.context,
            self.master.pk,
            draft.pk,
            {"expected_revision": draft.revision, "values": {key: "KEPT"}},
        )
        self.assertEqual(self.post(data=data).status_code, 409)
        self.assertEqual(DraftRow.objects.count(), 1)
        self.assertEqual(Draft.objects.count(), 1)

    def test_multipart_pair_csv_only_and_stale_master_fail_without_work(self):
        self.assertEqual(self.post(name="unsafe.xlsx").status_code, 400)
        self.assertEqual(self.post(data=self.data() | {"draft_id": str(uuid4())}).status_code, 400)
        self.assertEqual(self.post(data=self.data() | {"unexpected": "x"}).status_code, 400)
        self.assertEqual(
            self.post(
                data=self.data() | {"expected_revision": self.master.revision + 1}
            ).status_code,
            409,
        )
        self.assertEqual(Draft.objects.count(), 0)

    def test_commit_checks_master_revision_again_after_parsing(self):
        original = services.inspect_csv

        def changed(*args):
            result = original(*args)
            Maestra.objects.filter(pk=self.master.pk).update(revision=self.master.revision + 1)
            return result

        with patch.object(services, "inspect_csv", side_effect=changed):
            self.assertEqual(self.post().status_code, 409)
        self.assertEqual(Draft.objects.count(), 0)
        self.assertEqual(ImportPreview.objects.count(), 0)

    def test_permission_revoked_during_parsing_is_rechecked(self):
        original = services.inspect_csv

        def revoked(*args):
            result = original(*args)
            Grant.objects.filter(user=self.user, capability="masters.import").delete()
            return result

        with patch.object(services, "inspect_csv", side_effect=revoked):
            self.assertEqual(self.post().status_code, 404)
        self.assertEqual(Draft.objects.count(), 0)

    def test_failure_during_persistence_rolls_back_all_domain_success_audit_and_files(self):
        before = self.snapshot()
        with patch.object(
            ImportRow.objects, "bulk_create", side_effect=RuntimeError("Synthetic failure")
        ):
            with self.assertRaises(RuntimeError):
                services.prepare_csv(self.context, self.master.pk, self.data(), content=VALID)
        self.assertEqual(self.snapshot(), before)

    def test_concurrent_identical_uploads_commit_one_draft_and_receipt(self):
        data = self.data()
        barrier = Barrier(2)
        original = services.inspect_csv

        def inspect(*args):
            result = original(*args)
            barrier.wait(timeout=15)
            return result

        def run():
            close_old_connections()
            try:
                result = services.prepare_csv(self.context, self.master.pk, data, content=VALID)
                return result["draft"].pk, result["import"].pk
            finally:
                close_old_connections()

        with (
            patch.object(services, "inspect_csv", side_effect=inspect),
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            futures = [pool.submit(run), pool.submit(run)]
            results = [future.result(timeout=25) for future in futures]
        self.assertEqual(results[0], results[1])
        self.assertEqual(Draft.objects.count(), 1)
        self.assertEqual(ImportPreview.objects.count(), 1)
        self.assertEqual(IdempotencyReceipt.objects.count(), 1)
