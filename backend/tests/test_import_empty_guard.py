"""Empty import protection through the real API and durable job worker."""

from uuid import uuid4

from django.test import TransactionTestCase, override_settings

from maestras import draft_services
from maestras.models import ImportPreview, Version
from operations import services
from tests import test_master_csv_template as fixtures


@override_settings(ALLOWED_HOSTS=["testserver"])
class EmptyImportGuardTests(TransactionTestCase):
    setUp = fixtures.MasterCsvTemplateTests.setUp
    draft = fixtures.MasterCsvTemplateTests.draft
    upload = fixtures.MasterCsvTemplateTests.upload
    domain_snapshot = fixtures.MasterCsvTemplateTests.domain_snapshot

    def populated_draft(self):
        draft = self.draft()
        values = {
            field["id"]: "KEEP" if field["is_key"] else "Existing data"
            for field in draft.schema.fields
            if field["source_name"] != "Periodo"
        }
        draft, _ = draft_services.change_row(
            self.context,
            self.master.pk,
            draft.pk,
            {"expected_revision": draft.revision, "values": values},
        )
        return draft

    def job(self, draft, content):
        return services.enqueue(
            self.context,
            self.master.pk,
            {
                "request_id": str(uuid4()),
                "kind": "import",
                "draft_id": str(draft.pk),
                "expected_revision": draft.revision,
            },
            content=content,
            file_format="csv",
        )

    def test_header_only_upload_rejected_before_staging_without_touching_draft(self):
        template = self.client.get(self.url).content
        draft = self.populated_draft()
        before = self.domain_snapshot()
        response = self.upload(draft, template)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["code"], "validation_error")
        self.assertIn("no contiene registros", response.json()["message"])
        self.assertEqual(self.domain_snapshot(), before)

    def test_empty_async_job_fails_without_preview_or_draft_change(self):
        template = self.client.get(self.url).content
        draft = self.populated_draft()
        before = self.domain_snapshot()
        job = self.job(draft, template)
        self.assertTrue(services.process_once())
        job.refresh_from_db()
        self.assertEqual((job.status, job.error_code), ("failed", "validation_error"))
        self.assertIsNone(job.result)
        error = services.dto(job)["error"]
        self.assertEqual(error["code"], "validation_error")
        self.assertIn("registros", error["message"])
        self.assertIn("UTF-8", error["message"])
        self.assertIn("comas", error["message"])
        self.assertNotIn("XLSX", error["message"])
        self.assertEqual(self.domain_snapshot(), before)

    def test_retiring_every_preview_row_disables_and_rejects_confirm_preserving_draft(self):
        template = self.client.get(self.url).content
        draft = self.populated_draft()
        preview = self.upload(draft, template + b"NEW,202609,Example\r\n").json()
        base = f"/api/v1/masters/{self.master.pk}/drafts/{draft.pk}/imports/{preview['id']}"
        stored = ImportPreview.objects.get(pk=preview["id"])
        row = stored.rows.get()
        response = self.client.delete(
            f"{base}/rows/{row.row_id}",
            {"expected_revision": preview["revision"], "expected_draft_revision": draft.revision},
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 200)
        preview = response.json()
        self.assertEqual(preview["row_count"], 0)
        self.assertFalse(preview["can_confirm"])
        before = self.domain_snapshot()
        response = self.client.post(
            f"{base}/confirm",
            {
                "expected_revision": preview["revision"],
                "expected_draft_revision": draft.revision,
                "request_id": str(uuid4()),
                "confirm_replace": True,
            },
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.domain_snapshot(), before)
        self.assertEqual(draft.rows.count(), 1)
        self.assertFalse(Version.objects.exists())

    def test_succeeded_job_has_rows_available_before_any_confirmation(self):
        template = self.client.get(self.url).content
        draft = self.draft()
        job = self.job(draft, template + b"NEW,202609,Example\r\n")
        services.process_once()
        job.refresh_from_db()
        self.assertEqual(job.status, "succeeded", job.error_code)
        base = (
            f"/api/v1/masters/{self.master.pk}/drafts/{draft.pk}/imports/{job.result['import_id']}"
        )
        preview = self.client.get(base).json()
        rows = self.client.get(f"{base}/rows").json()
        self.assertEqual(preview["row_count"], 1)
        self.assertEqual(rows["count"], 1)
        self.assertEqual(len(rows["results"]), 1)
        self.assertTrue(preview["can_confirm"])
        self.assertEqual(draft.rows.count(), 0)
        self.assertFalse(Version.objects.exists())
