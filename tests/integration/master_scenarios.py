"""Aceptación pública de Maestras; sin fuentes reales ni runtime de demo/aceptación."""

import io
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from unittest.mock import patch

from django.db import DatabaseError, close_old_connections
from django.test import TestCase, TransactionTestCase
from master_acceptance_fixtures import MasterAcceptanceFixtureMixin
from master_samples import (
    BACKS_KEY_FIELD,
    EXPORT_TEXT_CASES,
    MU_KEY_FIELDS,
    PERIOD_FIELD,
    backs_rows,
    matrix_duplicate_staging,
    matrix_rows,
    matrix_unicode_cases,
    period_correction_sample,
)
from openpyxl import load_workbook

from access import clock
from access.models import AuditEvent, Grant
from maestras.models import ImportRow, SchemaSnapshot, Version
from maestras.source_services import register_source
from maestras.source_storage import read_original
from notifications.models import Notification


class MasterAcceptance(MasterAcceptanceFixtureMixin, TestCase):
    def test_synthetic_period_override_is_hash_bound_and_preserves_original(self):
        sample = period_correction_sample()
        original = sample["original"]
        incoming = Path(self.private_storage.name) / "qa-mu-octubre.csv"
        incoming.write_bytes(original["content"])
        authorization = {
            "name": incoming.name,
            "sha256": original["sha256"],
            "kind": "matriz_unica",
            "period": "2026-10",
            "original": "202609",
        }
        # Sustitución acotada al proceso/base de QA; no modifica política ni fuentes locales.
        with patch("maestras.source_services.OCTOBER_SOURCE", authorization):
            source = register_source(self.mu.pk, incoming, "2026-10", actor_id=self.admin.pk)
            replay = register_source(self.mu.pk, incoming, "2026-10", actor_id=self.admin.pk)
        self.assertEqual(source.pk, replay.pk)
        self.assertEqual(source.sha256, original["sha256"])
        self.assertEqual(source.period_override, "2026-10")
        self.assertEqual(source.original_period, "202609")
        self.assertTrue(source.corrections)
        self.assertEqual(read_original(source), original["content"])
        self.assertEqual(incoming.read_bytes(), original["content"])
        draft = self.draft(source_id=str(source.pk))
        self.assertEqual(self.get_json(self.draft_path(draft) + "/rows")["count"], 0)
        response = self.post(
            self.client_owner,
            self.draft_path(draft) + "/imports",
            {
                "expected_revision": draft["revision"],
                "source_id": str(source.pk),
                "mode": "replace",
            },
        )
        self.assertEqual(response.status_code, 201)
        preview = response.json()
        rows = self.get_json(self.draft_path(draft) + f"/imports/{preview['id']}/rows")["results"]
        period_id = next(
            field["id"]
            for field in preview["schema"]["fields"]
            if field["source_name"] == PERIOD_FIELD
        )
        self.assertEqual({row["values"][period_id] for row in rows}, {"202610"})
        self.assertEqual(
            {
                row.original_values[period_id]
                for row in ImportRow.objects.filter(preview_id=preview["id"])
            },
            {"202609"},
        )
        self.assertEqual(read_original(source), original["content"])

    def test_operational_synthetic_is_not_a_marker_and_reader_can_open_periods(self):
        detail = self.get_json(self.route())
        self.assertIs(detail["synthetic"], True)
        self.assertEqual(detail["kind"], "matriz_unica")
        reader = self.new_client(self.read_only)
        self.assertEqual(reader.get("/api/v1" + self.route() + "/periods").status_code, 200)
        self.assertEqual(reader.get("/api/v1" + self.route() + "/versions").status_code, 200)
        self.assertEqual(reader.get("/api/v1" + self.route() + "/sources").status_code, 200)

    def test_operation_without_read_cannot_mutate_or_export(self):
        draft = self.draft()
        actor = self.user("operation-without-read", self.scope)
        for capability in (
            "masters.edit",
            "masters.import",
            "masters.structure",
            "masters.publish",
            "masters.export",
            "masters.delegate",
        ):
            self.master_grant(actor, self.mu, capability)
        client = self.new_client(actor)
        before = self.get_json(self.draft_path(draft))
        self.add_row(draft, matrix_rows()[0], client=client, status=404)
        self.assertEqual(
            client.get("/api/v1" + self.draft_path(draft) + "/export").status_code, 404
        )
        self.assertEqual(client.get("/api/v1" + self.route() + "/responsibility").status_code, 404)
        self.assertEqual(self.get_json(self.draft_path(draft)), before)

    def test_import_without_edit_cannot_correct_or_retire_staging(self):
        draft = self.draft()
        preview = self.upload_preview(
            draft, matrix_duplicate_staging("202610"), (*MU_KEY_FIELDS, PERIOD_FIELD)
        )
        actor = self.user("importer-without-edit", self.scope)
        self.master_grant(actor, self.mu, "masters.read")
        self.master_grant(actor, self.mu, "masters.import")
        client = self.new_client(actor)
        path = self.draft_path(draft) + f"/imports/{preview['id']}"
        rows = self.get_json(path + "/rows")["results"]
        self.assertEqual(client.get("/api/v1" + path + "/rows").status_code, 200)
        values = dict(rows[0]["values"])
        values.pop(
            next(
                field["id"]
                for field in draft["schema"]["fields"]
                if field["source_name"] == PERIOD_FIELD
            ),
            None,
        )
        payload = {
            "expected_revision": preview["revision"],
            "expected_draft_revision": draft["revision"],
        }
        changed = self.post(
            client,
            path + f"/rows/{rows[0]['id']}",
            {**payload, "values": values},
            method="patch",
        )
        removed = self.post(client, path + f"/rows/{rows[0]['id']}", payload, method="delete")
        self.assertEqual(changed.status_code, 404)
        self.assertEqual(removed.status_code, 404)
        self.assertEqual(self.get_json(path)["revision"], preview["revision"])
        self.assertEqual(self.get_json(path + "/rows")["results"], rows)

    def test_composite_and_single_keys_nfc_trim_case_and_empty_warnings(self):
        draft = self.draft()
        for row in matrix_rows():
            self.add_row(draft, row)
        before = self.get_json(self.draft_path(draft) + "/rows")
        self.add_row(draft, matrix_rows()[0], status=409)
        self.assertEqual(self.get_json(self.draft_path(draft) + "/rows"), before)
        for name in ("nfc_duplicate", "trim_duplicate"):
            isolated = self.draft()
            first, second = matrix_unicode_cases()[name]
            self.add_row(isolated, first)
            self.add_row(isolated, second, status=409)
            self.assertEqual(
                self.get_json(self.draft_path(isolated) + "/rows")["results"][0]["values"][
                    next(
                        field["id"]
                        for field in isolated["schema"]["fields"]
                        if field["source_name"] == "Quiebre"
                    )
                ],
                first["Quiebre"],
            )
        case = self.draft()
        for row in matrix_unicode_cases()["case_distinct"]:
            self.add_row(case, row)
        empty = self.draft()
        result = self.add_row(empty, matrix_unicode_cases()["empty_warning"][0]).json()
        self.assertGreater(result["validation_summary"]["warning_count"], 0)
        backs = self.draft(self.backs)
        for row in backs_rows():
            self.add_row(backs, row)
        self.add_row(backs, backs_rows()[0], status=409)

    def test_stale_revision_is_409_and_does_not_overwrite_first_writer(self):
        draft = self.draft()
        stale = dict(draft)
        self.add_row(draft, matrix_rows()[0])
        writer = self.new_client(self.writer)
        before = self.get_json(self.draft_path(draft) + "/rows")
        self.add_row(stale, matrix_rows()[1], client=writer, status=409)
        self.assertEqual(self.get_json(self.draft_path(draft) + "/rows"), before)
        self.assertEqual(self.get_json(self.draft_path(draft))["revision"], draft["revision"])

    def test_read_only_resource_scope_and_csrf_are_rechecked(self):
        draft = self.draft()
        read_only = self.new_client(self.read_only)
        self.assertEqual(read_only.get("/api/v1" + self.draft_path(draft)).status_code, 200)
        self.add_row(draft, matrix_rows()[0], client=read_only, status=404)
        denied = self.post(
            read_only,
            self.draft_path(draft) + "/imports",
            {
                "expected_revision": draft["revision"],
                "source_id": str(uuid.uuid4()),
                "mode": "replace",
            },
        )
        self.assertEqual(denied.status_code, 404)
        self.assertEqual(
            read_only.get("/api/v1" + self.draft_path(draft) + "/export").status_code,
            404,
        )
        self.assertEqual(read_only.get("/api/v1" + self.route(self.foreign)).status_code, 404)
        self.assertEqual(
            read_only.get(
                "/api/v1" + self.route(self.backs) + f"/drafts/{draft['id']}"
            ).status_code,
            404,
        )
        no_csrf = self.client_owner.post(
            "/api/v1" + self.draft_path(draft) + "/rows",
            data="{}",
            content_type="application/json",
        )
        self.assertEqual(no_csrf.status_code, 403)
        anonymous = self.new_client()
        self.assertEqual(anonymous.get("/api/v1" + self.route()).status_code, 403)

    def test_designation_does_not_grant_capabilities_and_publisher_must_be_responsible(
        self,
    ):
        admin = self.new_client(self.admin)
        responsibility = self.get_json(self.route() + "/responsibility", client=admin)
        changed = self.post(
            admin,
            self.route() + "/responsibility",
            {
                "expected_revision": responsibility["revision"],
                "responsible_id": str(self.read_only.pk),
            },
            method="patch",
        )
        self.assertEqual(changed.status_code, 200)
        self.assertFalse(
            Grant.objects.filter(
                user=self.read_only,
                capability="masters.publish",
                revoked_at__isnull=True,
            ).exists()
        )
        draft = self.draft()
        self.add_row(draft, matrix_rows()[0])
        response = self.post(
            self.client_owner,
            self.draft_path(draft) + "/publish",
            {
                "expected_revision": draft["revision"],
                "request_id": str(uuid.uuid4()),
                "period": draft["period"],
                "reason": "QA sin responsabilidad vigente",
            },
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(Version.objects.filter(master=self.mu).count(), 0)

    def test_staging_duplicates_keep_rows_retire_logically_then_confirm_once(self):
        draft = self.draft()
        before = self.get_json(self.draft_path(draft))
        preview = self.upload_preview(
            draft, matrix_duplicate_staging("202610"), (*MU_KEY_FIELDS, PERIOD_FIELD)
        )
        self.assertEqual(preview["row_count"], 8)
        self.assertFalse(preview["can_confirm"])
        self.assertEqual(self.get_json(self.draft_path(draft)), before)
        path = self.draft_path(draft) + f"/imports/{preview['id']}"
        rows = self.get_json(path + "/rows")["results"]
        self.assertEqual(len(rows), 8)
        self.assertEqual({row["source_row_number"] for row in rows}, set(range(2, 10)))
        denied, _, _ = self.confirm(draft, preview)
        self.assertEqual(denied.status_code, 409)
        for row in sorted(rows, key=lambda value: value["source_row_number"])[-2:]:
            retired = self.post(
                self.client_owner,
                path + f"/rows/{row['id']}",
                {
                    "expected_revision": preview["revision"],
                    "expected_draft_revision": draft["revision"],
                },
                method="delete",
            )
            self.assertEqual(retired.status_code, 200)
            preview = retired.json()
        self.assertEqual(ImportRow.objects.filter(preview_id=preview["id"]).count(), 8)
        self.assertEqual(
            ImportRow.objects.filter(preview_id=preview["id"], retired=True).count(), 2
        )
        validated = self.post(
            self.client_owner,
            path + "/validate",
            {
                "expected_revision": preview["revision"],
                "expected_draft_revision": draft["revision"],
            },
        )
        self.assertEqual(validated.status_code, 200)
        preview = validated.json()
        self.assertTrue(preview["can_confirm"])
        response, confirm_path, payload = self.confirm(draft, preview)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["import"]["status"], "confirmed")
        self.assertEqual(self.get_json(self.draft_path(draft) + "/rows")["count"], 6)
        again = self.post(self.client_owner, confirm_path, payload)
        self.assertEqual(again.status_code, 200)
        self.assertEqual(again.json()["draft"]["revision"], response.json()["draft"]["revision"])
        conflicting = self.post(
            self.client_owner,
            confirm_path,
            {**payload, "expected_revision": payload["expected_revision"] + 1},
        )
        self.assertEqual(conflicting.status_code, 409)

    def test_import_confirmation_audit_failure_rolls_back_draft_and_staging(self):
        draft = self.draft(self.backs)
        preview = self.upload_preview(
            draft, backs_rows("202610"), (BACKS_KEY_FIELD, PERIOD_FIELD, "Item")
        )
        validated = self.post(
            self.client_owner,
            self.draft_path(draft) + f"/imports/{preview['id']}/validate",
            {
                "expected_revision": preview["revision"],
                "expected_draft_revision": draft["revision"],
            },
        )
        self.assertEqual(validated.status_code, 200)
        preview = validated.json()
        before = self.get_json(self.draft_path(draft))
        with patch.object(
            AuditEvent.objects, "create", side_effect=DatabaseError("QA atomic import")
        ):
            response, _, _ = self.confirm(draft, preview)
        self.assertEqual(response.status_code, 503)
        self.assertEqual(self.get_json(self.draft_path(draft)), before)
        self.assertEqual(self.get_json(self.draft_path(draft) + "/rows")["count"], 0)
        self.assertEqual(
            self.get_json(self.draft_path(draft) + f"/imports/{preview['id']}")["status"],
            "preview",
        )

    def test_publish_immutable_history_safe_excel_replay_and_notice_revocation(self):
        draft = self.draft()
        for index, text in enumerate(EXPORT_TEXT_CASES):
            row = {**matrix_rows()[0], "Quiebre": text, "Motivo": f"QA {index}"}
            self.add_row(draft, row)
        response, path, payload = self.publish(draft)
        self.assertEqual(response.status_code, 200)
        version = response.json()
        original = self.get_json(self.route() + f"/versions/{version['id']}/rows")
        self.add_row(draft, matrix_rows()[1], status=409)
        replay = self.post(self.client_owner, path, payload)
        self.assertEqual(replay.status_code, 200)
        self.assertEqual(replay.json()["id"], version["id"])
        self.assertEqual(Version.objects.filter(master=self.mu).count(), 1)
        self.assertEqual(
            self.post(self.client_owner, path, {**payload, "reason": "Otro motivo QA"}).status_code,
            409,
        )
        export = self.client_owner.get(
            "/api/v1" + self.route() + f"/versions/{version['id']}/export"
        )
        self.assertEqual(export.status_code, 200)
        self.assertEqual(export["Cache-Control"], "no-store")
        self.assertEqual(export["X-Content-Type-Options"], "nosniff")
        with zipfile.ZipFile(io.BytesIO(export.content)) as workbook:
            self.assertFalse(
                any(
                    name.endswith("vbaProject.bin") or "externalLinks/" in name
                    for name in workbook.namelist()
                )
            )
        workbook = load_workbook(io.BytesIO(export.content), read_only=True, data_only=False)
        cells = [cell for row in workbook.active.iter_rows() for cell in row]
        self.assertFalse(any(cell.data_type == "f" for cell in cells))
        self.assertTrue(set(EXPORT_TEXT_CASES).issubset({cell.value for cell in cells}))
        workbook.close()
        cloned = self.draft(base_version_id=version["id"])
        cloned_rows = self.get_json(self.draft_path(cloned) + "/rows")["results"]
        retired = self.post(
            self.client_owner,
            self.draft_path(cloned) + f"/rows/{cloned_rows[0]['id']}",
            {"expected_revision": cloned["revision"]},
            method="delete",
        )
        self.assertEqual(retired.status_code, 200)
        self.assertEqual(self.get_json(self.route() + f"/versions/{version['id']}/rows"), original)
        notices = self.get_json("/notifications")["results"]
        publication = [notice for notice in notices if notice["kind"] == "master.published"]
        self.assertEqual(len(publication), 1)
        self.assertEqual(publication[0]["target_url"], self.route() + f"/versions/{version['id']}")
        Grant.objects.filter(
            user=self.reader,
            resource=self.master,
            capability="masters.read",
            revoked_at__isnull=True,
        ).update(revoked_at=clock.now())
        self.assertEqual(
            self.client_owner.get("/api/v1" + publication[0]["target_url"]).status_code,
            404,
        )
        self.assertEqual(self.get_json("/notifications")["unread_count"], 0)
        self.assertFalse(
            any(
                notice["kind"] == "master.published"
                for notice in self.get_json("/notifications")["results"]
            )
        )

    def test_structure_uses_new_snapshot_and_protects_period_and_key_fields(self):
        draft = self.draft()
        path = self.draft_path(draft)
        original_schema = SchemaSnapshot.objects.get(pk=draft["schema_id"]).fields
        added = self.post(
            self.client_owner,
            path + "/fields",
            {
                "expected_revision": draft["revision"],
                "current_password": self.password,
                "field": {
                    "label": "Nota QA",
                    "source_name": "Nota_QA",
                    "type": "string",
                    "is_key": False,
                },
            },
        )
        self.assertEqual(added.status_code, 200)
        current = added.json()
        self.assertNotEqual(current["schema_id"], draft["schema_id"])
        self.assertEqual(SchemaSnapshot.objects.get(pk=draft["schema_id"]).fields, original_schema)
        for field in current["schema"]["fields"]:
            if field["is_key"] or field["source_name"] == PERIOD_FIELD:
                denied = self.post(
                    self.client_owner,
                    path + f"/fields/{field['id']}",
                    {
                        "expected_revision": current["revision"],
                        "current_password": self.password,
                        "retired": True,
                    },
                    method="patch",
                )
                self.assertEqual(denied.status_code, 409)
        writer = self.new_client(self.writer)
        denied = self.post(
            writer,
            path + "/fields",
            {
                "expected_revision": current["revision"],
                "current_password": self.password,
                "field": {
                    "label": "Otra QA",
                    "source_name": "Otra_QA",
                    "type": "string",
                    "is_key": False,
                },
            },
        )
        self.assertEqual(denied.status_code, 404)

    def test_retired_column_and_row_preserve_published_values_and_structure(self):
        draft = self.draft()
        added = self.post(
            self.client_owner,
            self.draft_path(draft) + "/fields",
            {
                "expected_revision": draft["revision"],
                "current_password": self.password,
                "field": {
                    "label": "Nota histórica QA",
                    "source_name": "Nota_QA",
                    "type": "string",
                    "is_key": False,
                },
            },
        )
        self.assertEqual(added.status_code, 200)
        draft = added.json()
        for index, semantic in enumerate(matrix_rows()[:2]):
            self.add_row(draft, {**semantic, "Nota_QA": f"Valor histórico QA {index}"})
        published, _, _ = self.publish(draft)
        self.assertEqual(published.status_code, 200)
        version = published.json()
        history = self.get_json(self.route() + f"/versions/{version['id']}/rows")
        old_schema = SchemaSnapshot.objects.get(pk=version["schema_id"]).fields
        newer = self.draft(base_version_id=version["id"])
        optional = next(
            field for field in newer["schema"]["fields"] if field["source_name"] == "Nota_QA"
        )
        retired = self.post(
            self.client_owner,
            self.draft_path(newer) + f"/fields/{optional['id']}",
            {
                "expected_revision": newer["revision"],
                "current_password": self.password,
                "retired": True,
            },
            method="patch",
        )
        self.assertEqual(retired.status_code, 200)
        newer = retired.json()
        old_row = history["results"][0]["id"]
        deleted = self.post(
            self.client_owner,
            self.draft_path(newer) + f"/rows/{old_row}",
            {"expected_revision": newer["revision"]},
            method="delete",
        )
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(self.get_json(self.draft_path(newer) + "/rows")["count"], 1)
        self.assertEqual(self.get_json(self.route() + f"/versions/{version['id']}/rows"), history)
        self.assertEqual(SchemaSnapshot.objects.get(pk=version["schema_id"]).fields, old_schema)

    def test_publish_audit_failure_is_atomic(self):
        draft = self.draft()
        self.add_row(draft, matrix_rows()[0])
        validation = self.post(
            self.client_owner,
            self.draft_path(draft) + "/validate",
            {"expected_revision": draft["revision"]},
        )
        self.assertEqual(validation.status_code, 200)
        draft["revision"] = validation.json()["draft"]["revision"]
        before = self.get_json(self.draft_path(draft))
        with patch.object(
            AuditEvent.objects, "create", side_effect=DatabaseError("QA atomic publish")
        ):
            response = self.post(
                self.client_owner,
                self.draft_path(draft) + "/publish",
                {
                    "expected_revision": draft["revision"],
                    "request_id": str(uuid.uuid4()),
                    "period": draft["period"],
                    "reason": "QA fallo transaccional",
                },
            )
        self.assertEqual(response.status_code, 503)
        self.assertEqual(self.get_json(self.draft_path(draft)), before)
        self.assertEqual(Version.objects.filter(master=self.mu).count(), 0)
        self.assertFalse(
            any(
                notice["kind"] == "master.published"
                for notice in self.get_json("/notifications")["results"]
            )
        )


class ConcurrentMasterAcceptance(MasterAcceptanceFixtureMixin, TransactionTestCase):
    def simultaneous_same_request(self, path, payload):
        clients = (self.client_owner, self.new_client(self.reader))
        barrier = Barrier(2)

        def send(index):
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                response = self.post(clients[index], path, payload)
                return response.status_code, response.json()
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            return list(pool.map(send, range(2)))

    def test_concurrent_confirmation_same_request_creates_one_result(self):
        draft = self.draft(self.backs)
        preview = self.upload_preview(
            draft, backs_rows("202610"), (BACKS_KEY_FIELD, PERIOD_FIELD, "Item")
        )
        path = self.draft_path(draft) + f"/imports/{preview['id']}"
        valid = self.post(
            self.client_owner,
            path + "/validate",
            {
                "expected_revision": preview["revision"],
                "expected_draft_revision": draft["revision"],
            },
        )
        self.assertEqual(valid.status_code, 200)
        preview = valid.json()
        results = self.simultaneous_same_request(
            path + "/confirm",
            {
                "expected_revision": preview["revision"],
                "expected_draft_revision": draft["revision"],
                "request_id": str(uuid.uuid4()),
                "confirm_replace": True,
            },
        )
        self.assertEqual([code for code, _ in results], [200, 200])
        self.assertEqual(results[0][1]["draft"]["revision"], results[1][1]["draft"]["revision"])
        self.assertEqual(self.get_json(self.draft_path(draft) + "/rows")["count"], 3)
        self.assertEqual(self.get_json(path)["status"], "confirmed")

    def test_concurrent_publication_same_request_creates_one_version_and_notice(self):
        draft = self.draft()
        self.add_row(draft, matrix_rows()[0])
        valid = self.post(
            self.client_owner,
            self.draft_path(draft) + "/validate",
            {"expected_revision": draft["revision"]},
        )
        self.assertEqual(valid.status_code, 200)
        payload = {
            "expected_revision": valid.json()["draft"]["revision"],
            "request_id": str(uuid.uuid4()),
            "period": draft["period"],
            "reason": "QA publicación concurrente idempotente",
        }
        results = self.simultaneous_same_request(self.draft_path(draft) + "/publish", payload)
        self.assertEqual([code for code, _ in results], [200, 200])
        self.assertEqual(results[0][1]["id"], results[1][1]["id"])
        self.assertEqual(Version.objects.filter(master=self.mu).count(), 1)
        self.assertEqual(
            Notification.objects.filter(owner=self.reader, kind="master.published").count(),
            1,
        )

    def test_two_simultaneous_writers_accept_one_revision_without_lost_update(self):
        draft = self.draft()
        clients = (self.client_owner, self.new_client(self.writer))
        barrier = Barrier(2)
        path = self.draft_path(draft) + "/rows"

        def write(index):
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                response = self.post(
                    clients[index],
                    path,
                    {
                        "expected_revision": draft["revision"],
                        "values": self.values(draft, matrix_rows()[index]),
                    },
                )
                return response.status_code
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(write, range(2)))
        self.assertEqual(sorted(results), [201, 409])
        self.assertEqual(self.get_json(self.draft_path(draft) + "/rows")["count"], 1)
        self.assertEqual(self.get_json(self.draft_path(draft))["revision"], draft["revision"] + 1)
