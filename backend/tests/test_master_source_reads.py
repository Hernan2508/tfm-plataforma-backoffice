"""Synthetic source reads, metadata provenance and additive legacy preservation."""

import hashlib
import io
import tempfile
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import Client, TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from jsonschema import Draft202012Validator, FormatChecker
from openpyxl import load_workbook

from access import clock
from access.context import OperationContext
from access.contracts import contract
from access.models import AuditEvent, Grant, LoginSession, Master, Scope, User
from maestras import draft_services, import_services
from maestras.models import (
    Draft,
    DraftRow,
    ImportPreview,
    Maestra,
    MasterEvent,
    ResponsibilityDesignation,
    SchemaSnapshot,
    SourceFile,
    Version,
    VersionRow,
)
from maestras.publication_services import publish_draft
from maestras.source_services import register_source
from maestras.source_storage import store_original


@override_settings(ALLOWED_HOSTS=["testserver"])
class MasterSourceReadTests(TransactionTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="source-reads-synthetic-")
        self.addCleanup(self.temp.cleanup)
        setting = override_settings(MAESTRAS_PRIVATE_ROOT=self.temp.name)
        setting.enable()
        self.addCleanup(setting.disable)
        self.scope = Scope.objects.create(name="Synthetic source area")
        self.user = User.objects.create_user(
            "source-reader@tfm.test",
            scope=self.scope,
            status="active",
            display_name="Synthetic owner",
        )
        resource = Master.objects.create(scope=self.scope, name="Synthetic source resource")
        self.master = Maestra.objects.create(
            resource=resource, scope_id=self.scope.pk, kind="backs_agrupados", responsible=self.user
        )
        ResponsibilityDesignation.objects.create(
            master=self.master,
            responsible=self.user,
            assigned_by=self.user,
            assigned_at=clock.now(),
        )
        self.context = OperationContext(self.user.pk, self.user.session_epoch, uuid4())
        for cap in ("read", "export", "edit", "import", "publish"):
            Grant.objects.create(
                user=self.user,
                scope=self.scope,
                resource=resource,
                capability="masters." + cap,
                granted_by=self.user,
            )
        self.original = b"Back_Office_BA,Periodo,Extra,Item\nBACK-A,202610,=1+1,001\nBACK-B,202610,second,002\nBACK-C,202610,third,003\n"
        path = Path(self.temp.name) / "synthetic.csv"
        path.write_bytes(self.original)
        self.source = register_source(self.master.pk, path, "2026-10", actor_id=self.user.pk)
        self.master.refresh_from_db()
        self.client = Client(enforce_csrf_checks=True)
        self.client.force_login(self.user)
        LoginSession.objects.create(
            key=self.client.session.session_key, user=self.user, epoch=self.user.session_epoch
        )
        self.client.get("/api/v1/auth/csrf")
        self.url = f"/api/v1/masters/{self.master.pk}/sources/{self.source.pk}"

    def snapshot(self):
        return [
            list(model.objects.order_by("pk").values())
            for model in (
                Draft,
                DraftRow,
                ImportPreview,
                SourceFile,
                SchemaSnapshot,
                Version,
                VersionRow,
                AuditEvent,
                MasterEvent,
            )
        ]

    def validate(self, name, value):
        Draft202012Validator(
            {"$ref": "#/components/schemas/" + name, "components": contract()["components"]},
            format_checker=FormatChecker(),
        ).validate(value)

    def test_read_is_paginated_deterministic_bounded_and_has_no_domain_writes(self):
        before = self.snapshot()
        original = Path(self.source.original_path).read_bytes()
        first = self.client.get(self.url + "/rows?page_size=2")
        self.assertEqual(first.status_code, 200, first.content)
        value = first.json()
        # Response schema is taken from the shared operation rather than duplicated.
        operation = contract()["paths"]["/masters/{master_id}/sources/{source_id}/rows"]["get"]
        schema = operation["responses"]["200"]["content"]["application/json"]["schema"]
        Draft202012Validator(
            {**schema, "components": contract()["components"]}, format_checker=FormatChecker()
        ).validate(value)
        self.assertEqual(value["count"], 3)
        self.assertEqual([r["source_row_number"] for r in value["results"]], [2, 3])
        self.assertEqual(value, self.client.get(self.url + "/rows?page_size=2").json())
        second = self.client.get(value["next"]).json()
        self.assertEqual(second["results"][0]["source_row_number"], 4)
        self.assertIsNone(second["next"])
        self.assertNotIn("diagnostics", value)
        self.assertIn("no-store", first["Cache-Control"])
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(Path(self.source.original_path).read_bytes(), original)
        for query in (
            "page=0",
            "page_size=101",
            "page_size=0",
            "page=x",
            "unknown=x",
            "page=1&page=2",
        ):
            with patch("maestras.source_queries.read_original") as reader:
                response = self.client.get(self.url + "/rows?" + query)
                self.assertEqual(response.status_code, 400)
                reader.assert_not_called()

    def test_source_export_is_text_safe_and_separate_permission_with_fresh_revocation(self):
        response = self.client.get(self.url + "/export")
        self.assertEqual(response.status_code, 200, response.content[:100])
        workbook = load_workbook(io.BytesIO(response.content), data_only=False)
        self.assertEqual(workbook["Datos"]["C2"].value, "=1+1")
        self.assertEqual(workbook["Datos"]["C2"].data_type, "s")
        workbook.close()
        Grant.objects.filter(user=self.user, capability="masters.export").update(
            revoked_at=clock.now()
        )
        self.assertEqual(self.client.get(self.url + "/export").status_code, 404)
        self.assertEqual(self.client.get(self.url + "/rows").status_code, 200)
        Grant.objects.filter(user=self.user, capability="masters.read").update(
            revoked_at=clock.now()
        )
        self.assertEqual(self.client.get(self.url + "/rows").status_code, 404)

    def test_spoof_source_from_another_master_or_area_never_reads_private_file(self):
        for scope in (self.scope, Scope.objects.create(name="Synthetic foreign area")):
            resource = Master.objects.create(scope=scope, name="Synthetic foreign resource")
            other = Maestra.objects.create(
                resource=resource, scope_id=scope.pk, kind="matriz_unica"
            )
            forged = f"/api/v1/masters/{other.pk}/sources/{self.source.pk}/rows"
            with patch("maestras.source_queries.read_original") as reader:
                self.assertEqual(self.client.get(forged).status_code, 404)
                reader.assert_not_called()
            if scope == self.scope:
                Grant.objects.create(
                    user=self.user,
                    scope=scope,
                    resource=resource,
                    capability="masters.read",
                    granted_by=self.user,
                )
                with patch("maestras.source_queries.read_original") as reader:
                    self.assertEqual(self.client.get(forged).status_code, 404)
                    reader.assert_not_called()

    def test_sha_mismatch_and_invalid_parser_hide_path_and_preserve_source(self):
        with patch("maestras.files.MAX_ROWS", 1):
            response = self.client.get(self.url + "/rows")
            self.assertEqual(response.status_code, 400)
            self.assertNotIn(self.temp.name, response.content.decode())
        SourceFile.objects.filter(pk=self.source.pk).update(sha256="0" * 64)
        response = self.client.get(self.url + "/rows")
        self.assertEqual(response.status_code, 409)
        self.assertNotIn(self.temp.name, response.content.decode())
        original_path, digest = store_original(b"not a valid workbook", "xlsx")
        SourceFile.objects.filter(pk=self.source.pk).update(
            original_path=original_path, sha256=digest, format="xlsx"
        )
        response = self.client.get(self.url + "/rows")
        self.assertEqual(response.status_code, 400)
        self.assertNotIn(original_path, response.content.decode())
        self.assertFalse(Draft.objects.exists())
        self.assertFalse(ImportPreview.objects.exists())

    def test_periods_include_registered_source_and_names_without_opening_files_or_n_plus_one(self):
        with patch("maestras.source_queries.read_original") as reader:
            with CaptureQueriesContext(connection) as baseline:
                response = self.client.get(f"/api/v1/masters/{self.master.pk}/periods")
            self.assertEqual(response.status_code, 200, response.content)
            self.validate("MasterPeriodsTree", response.json())
            values = response.json()["results"][0]["periods"][0]
            self.assertEqual(values["drafts"], [])
            self.assertEqual(values["versions"], [])
            self.assertEqual(values["sources"][0]["registered_by"]["id"], str(self.user.pk))
            for index in range(8):
                SourceFile.objects.create(
                    master=self.master,
                    name=f"Synthetic {index}",
                    period="2026-10",
                    schema=self.source.schema,
                    sha256=hashlib.sha256(str(index).encode()).hexdigest(),
                    format="csv",
                    original_path="not-read",
                    registered_by=self.user,
                    registered_at=clock.now(),
                )
            with CaptureQueriesContext(connection) as batch:
                self.assertEqual(
                    self.client.get(f"/api/v1/masters/{self.master.pk}/periods").status_code, 200
                )
            self.assertEqual(len(batch), len(baseline))
            reader.assert_not_called()

    def test_draft_provenance_updates_validation_publication_and_copy_preserve_originals(self):
        created = draft_services.create_draft(
            self.context,
            self.master.pk,
            {"expected_revision": 0, "period": "2026-10", "source_id": str(self.source.pk)},
        )
        self.assertEqual(created.source_id, self.source.pk)
        self.assertEqual(created.updated_by_id, self.user.pk)
        self.assertEqual(created.updated_at, created.created_at)
        preview = import_services.create_preview(
            self.context,
            self.master.pk,
            created.pk,
            {"expected_revision": 0, "source_id": str(self.source.pk), "mode": "replace"},
        )
        _, created = import_services.confirm_preview(
            self.context,
            self.master.pk,
            created.pk,
            preview.pk,
            {
                "expected_revision": preview.revision,
                "expected_draft_revision": 0,
                "request_id": str(uuid4()),
                "confirm_replace": True,
            },
        )
        created, _ = draft_services.validate_draft(
            self.context, self.master.pk, created.pk, {"expected_revision": created.revision}
        )
        validated_at = created.updated_at
        created, _ = draft_services.validate_draft(
            self.context, self.master.pk, created.pk, {"expected_revision": created.revision}
        )
        self.assertEqual(created.updated_at, validated_at)
        version = publish_draft(
            self.context,
            self.master.pk,
            created.pk,
            {
                "expected_revision": created.revision,
                "period": "2026-10",
                "request_id": str(uuid4()),
                "reason": "Synthetic publication",
            },
        )
        original_version = list(version.rows.order_by("pk").values())
        self.master.refresh_from_db()
        copied = draft_services.create_draft(
            self.context,
            self.master.pk,
            {
                "expected_revision": self.master.revision,
                "period": "2026-11",
                "base_version_id": str(version.pk),
            },
        )
        self.assertEqual(copied.base_version_id, version.pk)
        self.assertIsNone(copied.source_id)
        row = copied.rows.first()
        draft_services.change_row(
            self.context,
            self.master.pk,
            copied.pk,
            {
                "expected_revision": copied.revision,
                "values": {copied.schema.fields[2]["id"]: "Synthetic change"},
            },
            row_id=row.row_id,
        )
        self.assertEqual(list(version.rows.order_by("pk").values()), original_version)
        self.assertEqual(Path(self.source.original_path).read_bytes(), self.original)
        self.source.refresh_from_db()
        self.assertIsNotNone(self.source.registered_at)


class MasterMetadataMigrationTests(TransactionTestCase):
    def test_nullable_additions_preserve_legacy_rows_without_invented_authorship(self):
        executor = MigrationExecutor(connection)
        latest = executor.loader.graph.leaf_nodes()
        old = [("maestras", "0003_maestra_master_kind_scope_origin_unique")]
        executor.migrate(old)
        try:
            apps = executor.loader.project_state(old).apps
            scope = Scope.objects.create(name="Synthetic migration source")
            user = User.objects.create_user(
                "source-migration@tfm.test", scope=scope, display_name="Synthetic legacy"
            )
            resource = Master.objects.create(scope=scope, name="Synthetic legacy resource")
            master = apps.get_model("maestras", "Maestra").objects.create(
                resource_id=resource.pk, scope_id=scope.pk, kind="backs_agrupados"
            )
            schema = apps.get_model("maestras", "SchemaSnapshot").objects.create(
                master=master, fields=[]
            )
            source = apps.get_model("maestras", "SourceFile").objects.create(
                master=master,
                name="legacy.csv",
                period="2026-10",
                schema=schema,
                format="csv",
                original_path="private-legacy-not-read",
                sha256="a" * 64,
            )
            draft = apps.get_model("maestras", "Draft").objects.create(
                master=master, schema=schema, period="2026-10", created_by_id=user.pk
            )
            MigrationExecutor(connection).migrate(latest)
            self.assertEqual(SourceFile.objects.get(pk=source.pk).sha256, "a" * 64)
            saved = Draft.objects.get(pk=draft.pk)
            self.assertEqual(saved.created_at, draft.created_at)
            self.assertEqual(saved.created_by_id, user.pk)
            self.assertTrue(
                all(
                    getattr(saved, field) is None
                    for field in ("updated_at", "updated_by_id", "source_id", "base_version_id")
                )
            )
            self.assertIsNone(SourceFile.objects.get(pk=source.pk).registered_at)
            self.assertIsNone(SourceFile.objects.get(pk=source.pk).registered_by_id)
        finally:
            MigrationExecutor(connection).migrate(latest)
