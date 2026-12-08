"""Maestras operativas explícitas exclusivamente para PostgreSQL aislado de QA."""

import uuid
from tempfile import TemporaryDirectory

from acceptance_fixtures import AcceptanceFixtureMixin
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from django.test.client import BOUNDARY, MULTIPART_CONTENT, encode_multipart
from master_samples import BACKS_KEY_FIELD, MU_KEY_FIELDS, PERIOD_FIELD, csv_upload

from access.models import Grant, Master
from maestras.models import Maestra, SchemaSnapshot

MASTER_CAPABILITIES = (
    "masters.read",
    "masters.edit",
    "masters.import",
    "masters.structure",
    "masters.publish",
    "masters.export",
    "masters.delegate",
)


class MasterAcceptanceFixtureMixin(AcceptanceFixtureMixin):
    def setUp(self):
        super().setUp()
        self.private_storage = TemporaryDirectory(prefix="qa-maestras-private-")
        self.addCleanup(self.private_storage.cleanup)
        storage_settings = override_settings(MAESTRAS_PRIVATE_ROOT=self.private_storage.name)
        storage_settings.enable()
        self.addCleanup(storage_settings.disable)
        self.mu = self.operational_master(self.master, "matriz_unica", MU_KEY_FIELDS)
        backs_resource = Master.objects.create(scope=self.scope, name="Backs QA sintéticos")
        self.backs = self.operational_master(backs_resource, "backs_agrupados", (BACKS_KEY_FIELD,))
        self.foreign = Master.objects.create(
            scope=self.other, name="Recurso QA ajeno sin activación operacional"
        )
        for master in (self.mu, self.backs):
            for capability in MASTER_CAPABILITIES:
                self.master_grant(self.reader, master, capability)
            for capability in ("masters.read", "masters.delegate"):
                self.master_grant(self.admin, master, capability, delegable=True)
        self.writer = self.user("maestra-writer", self.scope)
        self.read_only = self.user("maestra-reader", self.scope)
        self.master_grant(self.writer, self.mu, "masters.read")
        self.master_grant(self.writer, self.mu, "masters.edit")
        self.master_grant(self.read_only, self.mu, "masters.read")
        self.client_owner = self.new_client(self.reader)

    def operational_master(self, resource, kind, keys):
        master = Maestra.objects.create(
            resource=resource,
            scope_id=resource.scope_id,
            kind=kind,
            synthetic=True,
            responsible=self.reader,
        )
        fields = [
            {
                "id": str(uuid.uuid4()),
                "label": name,
                "source_name": name,
                "type": "string",
                "is_key": name in keys,
                "retired": False,
            }
            for name in (*keys, PERIOD_FIELD, *(("Item",) if kind == "backs_agrupados" else ()))
        ]
        master.initial_schema = SchemaSnapshot.objects.create(master=master, fields=fields)
        master.save(update_fields=["initial_schema"])
        return master

    def master_grant(self, user, master, capability, delegable=False):
        return Grant.objects.create(
            user=user,
            scope_id=master.scope_id,
            resource=master.resource,
            capability=capability,
            delegable=delegable,
            granted_by=self.admin,
            reason="QA explícito actor ámbito recurso acción",
        )

    def route(self, master=None):
        return f"/masters/{(master or self.mu).pk}"

    def get_json(self, path, client=None):
        response = (client or self.client_owner).get("/api/v1" + path)
        self.assertEqual(response.status_code, 200)
        return response.json()

    def draft(self, master=None, period="2026-10", **extra):
        path = self.route(master)
        revision = self.get_json(path)["revision"]
        response = self.post(
            self.client_owner,
            path + "/drafts",
            {"expected_revision": revision, "period": period, **extra},
        )
        self.assertEqual(response.status_code, 201)
        return response.json()

    def draft_path(self, draft):
        return f"/masters/{draft['master_id']}/drafts/{draft['id']}"

    def values(self, draft, semantic):
        fields = {field["source_name"]: field["id"] for field in draft["schema"]["fields"]}
        return {fields[name]: value for name, value in semantic.items() if name != PERIOD_FIELD}

    def add_row(self, draft, semantic, client=None, status=201):
        response = self.post(
            client or self.client_owner,
            self.draft_path(draft) + "/rows",
            {
                "expected_revision": draft["revision"],
                "values": self.values(draft, semantic),
            },
        )
        self.assertEqual(response.status_code, status)
        if status == 201:
            draft["revision"] = response.json()["draft_revision"]
        return response

    def upload_preview(self, draft, rows, headers):
        upload = csv_upload(rows, headers)
        response = self.client_owner.generic(
            "POST",
            "/api/v1" + self.draft_path(draft) + "/imports",
            encode_multipart(
                BOUNDARY,
                {
                    "expected_revision": str(draft["revision"]),
                    "mode": "replace",
                    "file": SimpleUploadedFile(upload["filename"], upload["content"], "text/csv"),
                },
            ),
            content_type=MULTIPART_CONTENT,
            HTTP_X_CSRFTOKEN=self.client_owner.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 201)
        return response.json()

    def confirm(self, draft, preview, request_id=None):
        path = self.draft_path(draft) + f"/imports/{preview['id']}/confirm"
        payload = {
            "expected_revision": preview["revision"],
            "expected_draft_revision": draft["revision"],
            "request_id": request_id or str(uuid.uuid4()),
            "confirm_replace": True,
        }
        return self.post(self.client_owner, path, payload), path, payload

    def publish(self, draft, request_id=None):
        path = self.draft_path(draft)
        validation = self.post(
            self.client_owner,
            path + "/validate",
            {"expected_revision": draft["revision"]},
        )
        self.assertEqual(validation.status_code, 200)
        self.assertTrue(validation.json()["can_publish"])
        draft["revision"] = validation.json()["draft"]["revision"]
        payload = {
            "expected_revision": draft["revision"],
            "request_id": request_id or str(uuid.uuid4()),
            "period": draft["period"],
            "reason": "Publicación QA sintética",
        }
        return (
            self.post(self.client_owner, path + "/publish", payload),
            path + "/publish",
            payload,
        )
