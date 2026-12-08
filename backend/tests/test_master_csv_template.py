"""CSV templates expose headers only; imports still require staged validation."""

import csv
import io
from copy import deepcopy
from unittest.mock import patch
from uuid import uuid4

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client, TransactionTestCase, override_settings

from access.models import AuditEvent, Grant, Master, Scope
from maestras import draft_services
from maestras.models import (
    Draft,
    DraftRow,
    ImportPreview,
    Maestra,
    SchemaSnapshot,
    SourceFile,
    Version,
)
from tests import test_master_source_reads as fixtures


@override_settings(ALLOWED_HOSTS=["testserver"])
class MasterCsvTemplateTests(TransactionTestCase):
    def setUp(self):
        fixtures.MasterSourceReadTests.setUp(self)
        self.url = f"/api/v1/masters/{self.master.pk}/template.csv"

    def domain_snapshot(self):
        return [
            list(model.objects.order_by("pk").values())
            for model in (
                Maestra,
                SchemaSnapshot,
                SourceFile,
                Draft,
                DraftRow,
                ImportPreview,
                Version,
            )
        ]

    def draft(self):
        self.master.refresh_from_db()
        return draft_services.create_draft(
            self.context,
            self.master.pk,
            {"expected_revision": self.master.revision, "period": "2026-09"},
        )

    def upload(self, draft, content, name="maestra.csv"):
        return self.client.post(
            f"/api/v1/masters/{self.master.pk}/drafts/{draft.pk}/imports",
            {
                "expected_revision": str(draft.revision),
                "mode": "replace",
                "file": SimpleUploadedFile(name, content, content_type="text/csv"),
            },
            HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
        )

    def test_download_only_headers_no_draft_content_or_domain_mutation(self):
        before = self.domain_snapshot()
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Content-Type"], "text/csv; charset=utf-8")
        self.assertEqual(
            response["Content-Disposition"], 'attachment; filename="plantilla-maestra.csv"'
        )
        self.assertEqual(response["Cache-Control"], "no-store")
        self.assertEqual(response["X-Content-Type-Options"], "nosniff")
        self.assertTrue(response.content.startswith(b"\xef\xbb\xbf"))
        self.assertEqual(
            list(csv.reader(io.StringIO(response.content.decode("utf-8-sig")))),
            [["Back_Office_BA", "Periodo", "Extra", "Item"]],
        )
        self.assertEqual(self.domain_snapshot(), before)
        self.assertEqual(Draft.objects.count(), 0)
        audit = AuditEvent.objects.get(action="master.template.download", outcome="success")
        self.assertEqual(audit.actor_id, self.user.pk)
        self.assertEqual(audit.details["schema_id"], str(self.master.initial_schema_id))
        self.assertEqual(audit.details["column_count"], 4)
        self.assertNotIn("BACK-A", str(audit.details))
        self.assertNotIn(self.source.original_path, str(audit.details))

    def test_active_headers_keep_order_accents_and_csv_quoting(self):
        schema = self.master.initial_schema
        fields = deepcopy(schema.fields)
        fields[2]["source_name"] = 'Detalle, "Área"'
        retired = {**fields[2], "id": str(uuid4()), "source_name": "Retirada", "retired": True}
        schema.fields = [fields[1], fields[0], fields[2], fields[3], retired]
        schema.save(update_fields=["fields"])
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            list(csv.reader(io.StringIO(response.content.decode("utf-8-sig")))),
            [["Periodo", "Back_Office_BA", 'Detalle, "Área"', "Item"]],
        )
        self.assertNotIn(b"Retirada", response.content)
        draft = self.draft()
        preview = self.upload(draft, response.content + b"202609,BACK,Example,001\r\n")
        self.assertEqual(preview.status_code, 201)
        self.assertTrue(preview.json()["can_confirm"])

    def test_all_three_permissions_fresh_session_and_cross_scope_required(self):
        for capability in ("masters.read", "masters.edit", "masters.import"):
            grant = Grant.objects.get(user=self.user, capability=capability)
            grant.delete()
            self.assertEqual(self.client.get(self.url).status_code, 404)
            grant.pk = None
            grant.save(force_insert=True)
        self.assertEqual(self.client.get(self.url).status_code, 200)
        other = Scope.objects.create(name="Other template area")
        resource = Master.objects.create(scope=other, name="Other private master")
        master = Maestra.objects.create(resource=resource, scope_id=other.pk, kind="matriz_unica")
        self.assertEqual(
            self.client.get(f"/api/v1/masters/{master.pk}/template.csv").status_code, 404
        )
        self.assertEqual(Client().get(self.url).status_code, 403)
        self.user.session_epoch += 1
        self.user.save(update_fields=["session_epoch"])
        self.assertEqual(self.client.get(self.url).status_code, 403)

    def test_missing_schema_unknown_query_and_method_fail_without_draft(self):
        self.assertEqual(self.client.get(self.url + "?period=2026-09").status_code, 400)
        self.assertEqual(
            self.client.post(
                self.url,
                {},
                content_type="application/json",
                HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
            ).status_code,
            405,
        )
        self.master.initial_schema = None
        self.master.save(update_fields=["initial_schema"])
        self.assertEqual(self.client.get(self.url).status_code, 409)
        self.assertEqual(Draft.objects.count(), 0)

    def test_formula_and_oversized_headers_never_become_downloads(self):
        schema = self.master.initial_schema
        for name in ("＝SUM(1,1)", "\t=1+1", "x" * 151):
            fields = deepcopy(schema.fields)
            fields[2]["source_name"] = name
            schema.fields = fields
            schema.save(update_fields=["fields"])
            response = self.client.get(self.url)
            self.assertEqual(response.status_code, 400)
            self.assertNotIn("Content-Disposition", response)
        self.assertFalse(
            AuditEvent.objects.filter(action="master.template.download", outcome="success").exists()
        )
        self.assertEqual(Draft.objects.count(), 0)

    def test_downloaded_csv_import_stages_without_replacing_or_publishing(self):
        template = self.client.get(self.url).content
        draft = self.draft()
        response = self.upload(draft, template + b"BACK-NEW,202609,Example,001\r\n")
        self.assertEqual(response.status_code, 201)
        self.assertTrue(response.json()["can_confirm"])
        self.assertEqual(response.json()["row_count"], 1)
        self.assertEqual(draft.rows.count(), 0)
        self.assertEqual(Version.objects.count(), 0)
        self.assertEqual(ImportPreview.objects.get(pk=response.json()["id"]).status, "preview")

    def test_csv_wrong_headers_encoding_and_size_rejected_without_staging(self):
        draft = self.draft()
        for content in (
            b"Other,Periodo,Extra\nBACK,202609,a\n",
            b"\xff\xfecontent",
            b"PK\x03\x04fake-xlsx",
            b"Back_Office_BA,Periodo,Extra,Item\nBACK,202609,unsafe\x00text,001\n",
            b"Back_Office_BA,Periodo,Extra,Extra\nBACK,202609,a,b\n",
        ):
            self.assertEqual(self.upload(draft, content).status_code, 400)
        with patch("maestras.write_api.MAX_FILE_BYTES", 32):
            self.assertEqual(self.upload(draft, b"x" * 33).status_code, 413)
        self.assertEqual(ImportPreview.objects.count(), 0)
        self.assertEqual(draft.rows.count(), 0)

    def test_period_mismatch_and_duplicates_are_visible_and_cannot_confirm(self):
        draft = self.draft()
        content = self.client.get(self.url).content + b"BACK,202610,a,001\r\nBACK,202610,a,002\r\n"
        response = self.upload(draft, content)
        self.assertEqual(response.status_code, 201)
        preview = response.json()
        self.assertFalse(preview["can_confirm"])
        codes = {item["code"] for item in preview["diagnostics"]}
        self.assertTrue({"period_mismatch", "duplicate_key"} <= codes)
        confirm = self.client.post(
            f"/api/v1/masters/{self.master.pk}/drafts/{draft.pk}/imports/{preview['id']}/confirm",
            {
                "expected_revision": preview["revision"],
                "expected_draft_revision": draft.revision,
                "request_id": str(uuid4()),
                "confirm_replace": True,
            },
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(confirm.status_code, 409)
        self.assertEqual(draft.rows.count(), 0)
