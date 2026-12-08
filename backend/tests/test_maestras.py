"""Synthetic PostgreSQL acceptance for isolated drafts, imports and publication."""

import csv
import io
import json
import tempfile
from unittest.mock import patch
from uuid import uuid4

from django.db import IntegrityError, transaction
from django.test import Client, TransactionTestCase, override_settings
from jsonschema import Draft202012Validator, FormatChecker

from access import clock
from access.context import OperationContext
from access.contracts import contract
from access.errors import AccessError
from access.models import Area, AuditEvent, Grant, LoginSession, Master, Membership, Scope, User
from maestras import draft_services as drafts
from maestras import import_services as imports
from maestras.models import (
    DraftRow,
    FieldDependency,
    Maestra,
    ResponsibilityDesignation,
    SchemaSnapshot,
    Version,
    VersionRow,
)
from maestras.publication_services import publish_draft
from maestras.source_services import prepare_catalog, register_source
from maestras.validation import fields_from_headers
from notifications.models import Notification
from notifications.queries import inbox_snapshot
from notifications.services import mark_read


@override_settings(ALLOWED_HOSTS=["testserver"])
class MasterTests(TransactionTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="maestras-synthetic-")
        self.addCleanup(self.temp.cleanup)
        setting = override_settings(MAESTRAS_PRIVATE_ROOT=self.temp.name)
        setting.enable()
        self.addCleanup(setting.disable)
        self.scope = Scope.objects.create(name="masters-synthetic")
        self.user = User.objects.create_user(
            "master-owner@tfm.test",
            display_name="Owner QA",
            scope=self.scope,
            status="active",
            password="Synthetic-Master-2026!",
        )
        self.context = OperationContext(self.user.pk, self.user.session_epoch, uuid4())
        resource = Master.objects.create(scope=self.scope, name="Backs synthetic")
        self.master = Maestra.objects.create(
            resource=resource, scope_id=self.scope.pk, kind="backs_agrupados", responsible=self.user
        )
        ResponsibilityDesignation.objects.create(
            master=self.master,
            responsible=self.user,
            assigned_by=self.user,
            assigned_at=clock.now(),
        )
        self.fields = fields_from_headers(
            self.master.pk, self.master.kind, ["Back_Office_BA", "Periodo", "Extra", "Item"]
        )
        schema = SchemaSnapshot.objects.create(master=self.master, fields=self.fields)
        self.master.initial_schema = schema
        self.master.save()
        for cap in ("read", "edit", "import", "structure", "publish", "export", "delegate"):
            Grant.objects.create(
                user=self.user,
                scope=self.scope,
                resource=resource,
                capability="masters." + cap,
                granted_by=self.user,
                reason="Synthetic test",
            )
        self.draft = drafts.create_draft(
            self.context, self.master.pk, {"expected_revision": 0, "period": "2026-10"}
        )
        self.client = Client(enforce_csrf_checks=True)
        self.client.force_login(self.user)
        LoginSession.objects.create(
            key=self.client.session.session_key, user=self.user, epoch=self.user.session_epoch
        )
        self.client.get("/api/v1/auth/csrf")
        self.prefix = f"/api/v1/masters/{self.master.pk}/drafts/{self.draft.pk}"

    def values(self, key="BACK-01", extra="text"):
        return {
            self.fields[0]["id"]: key,
            self.fields[2]["id"]: extra,
            self.fields[3]["id"]: "001",
        }

    def add_row(self, key="BACK-01"):
        self.draft, row = drafts.change_row(
            self.context,
            self.master.pk,
            self.draft.pk,
            {"expected_revision": self.draft.revision, "values": self.values(key)},
        )
        return row

    def publish(self, request_id=None):
        return publish_draft(
            self.context,
            self.master.pk,
            self.draft.pk,
            {
                "expected_revision": self.draft.revision,
                "request_id": str(request_id or uuid4()),
                "period": "2026-10",
                "reason": "Synthetic publication",
            },
        )

    def csv(self, rows):
        output = io.StringIO(newline="")
        writer = csv.writer(output)
        writer.writerow([f["source_name"] for f in self.fields])
        # The fixture shorthand supplies Back, period and the optional detail.
        # Item is required independently of the unique Back business key.
        writer.writerows([*row, "001"] if len(row) == 3 else row for row in rows)
        return output.getvalue().encode()

    def preview(self, rows):
        return imports.create_preview(
            self.context,
            self.master.pk,
            self.draft.pk,
            {"expected_revision": self.draft.revision, "mode": "replace"},
            content=self.csv(rows),
            file_format="csv",
        )

    def revisions(self, preview):
        return {
            "expected_revision": preview.revision,
            "expected_draft_revision": self.draft.revision,
        }

    def test_compound_normalization_case_sensitive_and_required_back_error(self):
        self.add_row(" Café ")
        with self.assertRaises(AccessError) as error:
            self.add_row("Cafe\u0301")
        self.assertEqual(error.exception.status, 409)
        self.add_row("café")
        self.add_row("")
        self.assertFalse(self.draft.validation_summary["is_valid"])
        self.assertEqual(self.draft.validation_summary["warning_count"], 0)
        self.assertEqual(self.draft.validation_summary["error_count"], 1)

    def test_revision_conflict_and_resource_read_are_required_for_mutation(self):
        self.add_row()
        with self.assertRaises(AccessError) as error:
            drafts.change_row(
                self.context,
                self.master.pk,
                self.draft.pk,
                {"expected_revision": 0, "values": self.values("another")},
            )
        self.assertEqual(error.exception.status, 409)
        Grant.objects.filter(capability="masters.read").delete()
        with self.assertRaises(AccessError) as error:
            self.add_row("another")
        self.assertEqual(error.exception.status, 404)
        self.assertEqual(DraftRow.objects.count(), 1)

    def test_explicit_validation_responsibility_and_atomic_publication(self):
        self.add_row()
        with self.assertRaises(AccessError):
            self.publish()
        drafts.validate_draft(
            self.context, self.master.pk, self.draft.pk, {"expected_revision": self.draft.revision}
        )
        with patch("maestras.publication_services.publish_master_notice", side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                self.publish()
        self.assertEqual(Version.objects.count(), 0)
        self.assertFalse(
            AuditEvent.objects.filter(action="master.version.publish", outcome="success").exists()
        )
        self.assertEqual(Notification.objects.count(), 0)
        self.master.refresh_from_db()
        drafts.assign_responsible(
            self.context,
            self.master.pk,
            expected_revision=self.master.revision,
            responsible_id=None,
        )
        with self.assertRaises(AccessError) as error:
            self.publish()
        self.assertEqual(error.exception.status, 403)

    def test_publish_retry_payload_binding_and_immutable_period_copy(self):
        row = self.add_row()
        drafts.validate_draft(
            self.context, self.master.pk, self.draft.pk, {"expected_revision": self.draft.revision}
        )
        request_id = uuid4()
        version = self.publish(request_id)
        self.assertEqual(self.publish(request_id).pk, version.pk)
        self.assertEqual(Notification.objects.count(), 1)
        with self.assertRaises(AccessError):
            publish_draft(
                self.context,
                self.master.pk,
                self.draft.pk,
                {
                    "expected_revision": self.draft.revision,
                    "request_id": str(request_id),
                    "period": "2026-10",
                    "reason": "Different payload",
                },
            )
        with self.assertRaises(AccessError):
            self.add_row("forbidden")
        self.master.refresh_from_db()
        copied = drafts.create_draft(
            self.context,
            self.master.pk,
            {
                "expected_revision": self.master.revision,
                "period": "2026-11",
                "base_version_id": str(version.pk),
            },
        )
        self.assertEqual(copied.rows.get().row_id, row.row_id)
        self.assertEqual(copied.rows.get().values[self.fields[1]["id"]], "202611")
        self.assertEqual(version.rows.get().values[self.fields[1]["id"]], "202610")
        with self.assertRaises(IntegrityError), transaction.atomic():
            VersionRow.objects.create(
                version=version, key_hash=version.rows.get().key_hash, values={}
            )

    def test_staging_keeps_duplicates_and_originals_until_explicit_correct_confirm(self):
        preview = self.preview([["BACK", "202610", "A"], [" BACK ", "202610", "B"]])
        self.assertFalse(preview.summary["is_valid"])
        self.assertEqual(self.draft.rows.count(), 0)
        original = preview.rows.order_by("source_row").last()
        with self.assertRaises(AccessError):
            imports.confirm_preview(
                self.context,
                self.master.pk,
                self.draft.pk,
                preview.pk,
                {**self.revisions(preview), "request_id": str(uuid4()), "confirm_replace": True},
            )
        preview, _ = imports.change_import_row(
            self.context,
            self.master.pk,
            self.draft.pk,
            preview.pk,
            original.row_id,
            {**self.revisions(preview), "values": self.values("OTHER", "edited")},
        )
        original.refresh_from_db()
        self.assertEqual(original.original_values[self.fields[0]["id"]], " BACK ")
        self.assertTrue(preview.summary["is_valid"])
        data = {**self.revisions(preview), "request_id": str(uuid4()), "confirm_replace": True}
        preview, self.draft = imports.confirm_preview(
            self.context, self.master.pk, self.draft.pk, preview.pk, data
        )
        self.assertEqual(self.draft.rows.count(), 2)
        self.assertEqual(
            imports.confirm_preview(self.context, self.master.pk, self.draft.pk, preview.pk, data)[
                0
            ].pk,
            preview.pk,
        )

    def test_staging_retire_is_private_logical_and_edit_permission_required(self):
        preview = self.preview([["BACK", "202610", "A"], ["BACK", "202610", "B"]])
        row = preview.rows.last()
        edit_grant = Grant.objects.get(capability="masters.edit")
        edit_grant.delete()
        for retire in (True, False):
            with self.assertRaises(AccessError):
                imports.change_import_row(
                    self.context,
                    self.master.pk,
                    self.draft.pk,
                    preview.pk,
                    row.row_id,
                    {**self.revisions(preview), "values": self.values()},
                    retire=retire,
                )
        Grant.objects.create(
            user=self.user,
            scope=self.scope,
            resource_id=self.master.pk,
            capability="masters.edit",
            granted_by=self.user,
            reason="Synthetic test",
        )
        preview, _ = imports.change_import_row(
            self.context,
            self.master.pk,
            self.draft.pk,
            preview.pk,
            row.row_id,
            self.revisions(preview),
            retire=True,
        )
        row.refresh_from_db()
        self.assertTrue(row.retired)
        self.assertEqual(preview.rows.count(), 2)
        self.assertTrue(preview.summary["is_valid"])

    def test_retired_field_preserves_old_schema_and_values_and_checks_consumers(self):
        row = self.add_row()
        old_schema = self.draft.schema_id
        field = self.fields[2]
        dependency = FieldDependency.objects.create(
            master=self.master, field_id=field["id"], consumer_code="qa"
        )
        data = {
            "expected_revision": self.draft.revision,
            "current_password": "Synthetic-Master-2026!",
            "retired": True,
        }
        with self.assertRaises(AccessError):
            drafts.change_field(
                self.context, self.master.pk, self.draft.pk, data, field_id=field["id"]
            )
        dependency.active = False
        dependency.save()
        self.draft = drafts.change_field(
            self.context, self.master.pk, self.draft.pk, data, field_id=field["id"]
        )
        self.assertNotEqual(self.draft.schema_id, old_schema)
        self.assertFalse(SchemaSnapshot.objects.get(pk=old_schema).fields[2]["retired"])
        row.refresh_from_db()
        self.assertEqual(row.values[field["id"]], "text")

    def test_notice_list_count_and_mark_hide_revoked_resource(self):
        self.add_row()
        drafts.validate_draft(
            self.context, self.master.pk, self.draft.pk, {"expected_revision": self.draft.revision}
        )
        version = self.publish()
        notice = Notification.objects.get()
        self.assertEqual(notice.target_url, f"/masters/{self.master.pk}/versions/{version.pk}")
        self.assertEqual(inbox_snapshot(self.context, 1)[2], 1)
        Grant.objects.filter(capability="masters.read").delete()
        self.assertEqual(inbox_snapshot(self.context, 1), (0, [], 0))
        with self.assertRaises(AccessError):
            mark_read(self.context, notice.pk)

    def test_source_draft_opens_blocked_duplicates_without_loading_any_rows(self):
        from pathlib import Path

        path = Path(self.temp.name) / "source-202610.csv"
        path.write_bytes(self.csv([["BACK", "202610", "A"], ["BACK", "202610", "B"]]))
        source = register_source(self.master.pk, path, "2026-10", actor_id=self.user.pk)
        self.assertEqual(source.status, "blocked")
        self.assertEqual(
            register_source(self.master.pk, path, "2026-10", actor_id=self.user.pk).pk, source.pk
        )
        self.master.refresh_from_db()
        draft = drafts.create_draft(
            self.context,
            self.master.pk,
            {
                "expected_revision": self.master.revision,
                "period": "2026-10",
                "source_id": str(source.pk),
            },
        )
        self.assertEqual(draft.rows.count(), 0)
        preview = imports.create_preview(
            self.context,
            self.master.pk,
            draft.pk,
            {"expected_revision": 0, "source_id": str(source.pk), "mode": "replace"},
        )
        self.assertEqual(preview.rows.count(), 2)
        self.assertFalse(preview.summary["is_valid"])

    def test_http_contract_projection_filters_csrf_and_validation(self):
        self.add_row()
        response = self.client.get(self.prefix + "/rows?q=BACK&page_size=1")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["count"], 1)
        response = self.client.get(self.prefix)
        self.assertIsNone(response.json()["validated_revision"])
        document = contract()
        Draft202012Validator(
            {
                "$ref": "#/components/schemas/MasterDraftDetail",
                "components": document["components"],
            },
            format_checker=FormatChecker(),
        ).validate(response.json())
        self.assertEqual(self.client.get(self.prefix + "/rows?page=1&page=2").status_code, 400)
        self.assertEqual(
            self.client.post(
                self.prefix + "/validate",
                json.dumps({"expected_revision": 1}),
                content_type="application/json",
            ).status_code,
            403,
        )
        response = self.client.post(
            self.prefix + "/validate",
            json.dumps({"expected_revision": 1}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["draft"]["validated_revision"], 1)

    def test_discard_requires_role_confirmation_and_revision_and_keeps_history(self):
        area = Area.objects.create(scope=self.scope, code="COM", name="COM")
        membership = Membership.objects.create(
            user=self.user, area=area, role="viewer", created_by=self.user
        )
        preview = self.preview([["BACK-01", "202610", "sample"]])
        draft_url = self.prefix + "/discard"
        import_url = self.prefix + f"/imports/{preview.pk}/discard"

        def post(url, **data):
            return self.client.post(
                url,
                {"confirmation": "DESCARTAR", "expected_revision": 0, **data},
                content_type="application/json",
                HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
            ).status_code

        self.assertEqual(post(draft_url), 403)
        self.assertEqual(post(import_url, expected_draft_revision=0), 403)
        membership.role = "operator"
        membership.save(update_fields=["role"])
        designation = self.master.responsibility_designations.get()
        designation.ended_at = clock.now()
        designation.save(update_fields=["ended_at"])
        self.assertEqual(post(draft_url), 403)
        designation.ended_at = None
        designation.save(update_fields=["ended_at"])
        self.assertEqual(post(import_url, expected_draft_revision=0, confirmation="NO"), 400)
        self.assertEqual(post(import_url, expected_draft_revision=0, expected_revision=1), 409)
        self.assertEqual(post(import_url, expected_draft_revision=0), 204)
        self.assertEqual(self.client.get(import_url.removesuffix("/discard")).status_code, 404)
        preview.refresh_from_db()
        self.assertEqual(preview.status, "discarded")
        self.assertEqual(preview.rows.count(), 1)
        self.draft.refresh_from_db()
        self.assertEqual(self.draft.revision, 0)
        membership.role = "supervisor"
        membership.save(update_fields=["role"])
        self.assertEqual(post(draft_url), 204)
        self.assertEqual(self.client.get(self.prefix).status_code, 404)
        self.assertEqual(self.client.get(self.prefix.rsplit("/", 1)[0]).json()["count"], 0)
        self.assertEqual(
            AuditEvent.objects.filter(
                action__in=["master.draft.discard", "master.import.discard"], outcome="success"
            ).count(),
            2,
        )

    def test_provisioning_does_not_adopt_named_resources_or_create_grants(self):
        before = Grant.objects.count()
        with self.assertRaises(AccessError):
            prepare_catalog(
                self.scope.pk,
                self.user.pk,
                kind="matriz_unica",
                name="Backs synthetic",
                synthetic=True,
                actor_id=self.user.pk,
            )
        self.assertEqual(Grant.objects.count(), before)
        prepared = prepare_catalog(
            self.scope.pk,
            self.user.pk,
            kind="matriz_unica",
            name="New isolated synthetic",
            synthetic=True,
            actor_id=self.user.pk,
        )
        repeated = prepare_catalog(
            self.scope.pk,
            self.user.pk,
            kind="matriz_unica",
            name="New isolated synthetic",
            synthetic=True,
            actor_id=self.user.pk,
        )
        self.assertEqual(prepared.pk, repeated.pk)
        self.assertNotEqual(prepared.pk, self.master.pk)
        self.assertEqual(Grant.objects.count(), before)
        self.assertTrue(
            AuditEvent.objects.filter(action="master.catalog.register", actor=self.user).exists()
        )

    def test_reader_can_get_responsible_but_cannot_reassign(self):
        Grant.objects.exclude(capability="masters.read").delete()
        path = f"/api/v1/masters/{self.master.pk}/responsibility"
        self.assertEqual(self.client.get(path).status_code, 200)
        response = self.client.patch(
            path,
            json.dumps({"expected_revision": 1, "responsible_id": None}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 404)
        self.master.refresh_from_db()
        self.assertEqual(self.master.responsible_id, self.user.pk)

    def test_import_edit_filter_is_paginated_in_database_and_keeps_source_numbers(self):
        preview = self.preview(
            [["BACK", "202610", ""], ["BACK", "202610", "B"], ["OTHER", "202610", "C"]]
        )
        route = self.prefix + f"/imports/{preview.pk}/rows?issue=error&page_size=1"
        first = self.client.get(route).json()
        self.assertEqual(first["count"], 2)
        self.assertEqual(first["results"][0]["source_row_number"], 2)
        second = self.client.get(first["next"]).json()
        self.assertEqual(second["results"][0]["source_row_number"], 3)
        self.assertEqual(
            self.client.get(self.prefix + f"/imports/{preview.pk}/rows?q=OTHER").json()["count"], 1
        )
