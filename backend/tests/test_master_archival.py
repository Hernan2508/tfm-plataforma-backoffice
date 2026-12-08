"""Real PostgreSQL archival, concurrent CAS and historical preservation."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from uuid import uuid4

from django.db import close_old_connections, connection, transaction
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase, override_settings

from access import clock
from access.context import OperationContext
from access.errors import AccessError
from access.models import Area, AuditEvent, Grant, Membership
from maestras import archive_services, draft_services, import_services, job_operations
from maestras.home_queries import home_summary
from maestras.models import ImportPreview, MasterEvent, Version
from maestras.source_services import register_source
from maestras.source_storage import read_original
from tests import test_maestras as fixtures


@override_settings(ALLOWED_HOSTS=["testserver"])
class MasterArchivalTests(TransactionTestCase):
    values = fixtures.MasterTests.values
    add_row = fixtures.MasterTests.add_row
    publish = fixtures.MasterTests.publish
    csv = fixtures.MasterTests.csv

    def setUp(self):
        fixtures.MasterTests.setUp(self)
        area = Area.objects.create(scope=self.scope, code="COM", name="COM")
        self.membership = Membership.objects.create(
            user=self.user, area=area, role="administrator", created_by=self.user
        )
        self.path = Path(self.temp.name) / "synthetic.csv"
        self.path.write_bytes(self.csv([["BACK-01", "202610", "history"]]))
        self.source = register_source(self.master.pk, self.path, "2026-10", actor_id=self.user.pk)
        self.base = f"/api/v1/masters/{self.master.pk}"

    def payload(self):
        self.master.refresh_from_db()
        return {
            "expected_revision": self.master.revision,
            "confirmation": "ELIMINAR",
            "reason": "Corrección sintética del periodo",
        }

    def post(self, kind, value, payload=None, csrf=True):
        return self.client.post(
            f"{self.base}/{kind}/{value.pk}/archive",
            payload or self.payload(),
            content_type="application/json",
            **({"HTTP_X_CSRFTOKEN": self.client.cookies["tfm_csrftoken"].value} if csrf else {}),
        )

    def make_version(self):
        self.add_row()
        draft_services.validate_draft(
            self.context, self.master.pk, self.draft.pk, {"expected_revision": self.draft.revision}
        )
        return self.publish()

    def test_source_removed_from_catalog_but_original_rows_export_and_audit_survive(self):
        original = read_original(self.source)
        self.assertEqual(self.post("sources", self.source).status_code, 204)
        self.source.refresh_from_db()
        self.assertEqual(read_original(self.source), original)
        self.assertEqual(self.source.status, "available")
        self.assertEqual(self.source.archived_by_id, self.user.pk)
        self.assertEqual(self.client.get(self.base + "/sources").json()["results"], [])
        for suffix in ("rows", "export"):
            self.assertEqual(
                self.client.get(f"{self.base}/sources/{self.source.pk}/{suffix}").status_code, 200
            )
        for year in self.client.get(self.base + "/periods").json()["results"]:
            self.assertTrue(all(not p["sources"] for p in year["periods"]))
        audit = AuditEvent.objects.get(action="master.source.archive", outcome="success")
        self.assertEqual(audit.details["resource_id"], str(self.source.pk))
        self.assertEqual(audit.details["reason"], self.source.archive_reason)
        self.assertEqual(MasterEvent.objects.get(audit=audit).master_id, self.master.pk)
        self.assertNotIn(self.source.original_path, str(audit.details))

    def test_confirmation_reason_csrf_and_revision_are_enforced(self):
        data = self.payload()
        self.assertEqual(self.post("sources", self.source, data, csrf=False).status_code, 403)
        for changes in (
            {"confirmation": "eliminar"},
            {"reason": "short"},
            {"reason": " " * 10},
            {"reason": "x" * 501},
            {"reason": "reason\x00forbidden"},
            {"expected_revision": True},
        ):
            self.assertEqual(
                self.post("sources", self.source, {**data, **changes}).status_code, 400
            )
        self.assertEqual(
            self.post("sources", self.source, {**data, "expected_revision": 999}).status_code, 409
        )
        self.source.refresh_from_db()
        self.assertIsNone(self.source.archived_at)

    def test_roles_and_fresh_grants_for_both_document_types(self):
        version = self.make_version()
        for role in ("viewer", "operator"):
            self.membership.role = role
            self.membership.save(update_fields=["role"])
            self.master.responsibility_designations.update(ended_at=clock.now())
            for kind, item in (("sources", self.source), ("versions", version)):
                self.assertEqual(self.post(kind, item).status_code, 403)
        self.master.responsibility_designations.update(ended_at=None)
        self.assertEqual(self.post("sources", self.source).status_code, 204)
        self.membership.role = "supervisor"
        self.membership.save(update_fields=["role"])
        self.assertEqual(self.post("versions", version).status_code, 204)

    def test_permission_revocation_and_other_master_hidden(self):
        Grant.objects.filter(user=self.user, capability="masters.edit").delete()
        self.assertEqual(self.post("sources", self.source).status_code, 404)
        self.source.refresh_from_db()
        self.assertIsNone(self.source.archived_at)

    def test_no_new_drafts_imports_or_duplicate_registration_from_archived_source(self):
        self.assertEqual(self.post("sources", self.source).status_code, 204)
        with self.assertRaises(AccessError) as duplicate:
            register_source(self.master.pk, self.path, "2026-10", actor_id=self.user.pk)
        self.assertEqual(duplicate.exception.status, 409)
        with self.assertRaises(AccessError):
            draft_services.create_draft(
                self.context,
                self.master.pk,
                {**self.payload(), "period": "2026-10", "source_id": str(self.source.pk)},
            )
        with self.assertRaises(AccessError):
            import_services.create_preview(
                self.context,
                self.master.pk,
                self.draft.pk,
                {
                    "expected_revision": self.draft.revision,
                    "mode": "replace",
                    "source_id": str(self.source.pk),
                },
            )
        with self.assertRaises(AccessError):
            job_operations.authorize(
                self.context,
                self.master.pk,
                {
                    "kind": "import",
                    "draft_id": str(self.draft.pk),
                    "expected_revision": self.draft.revision,
                    "source_id": str(self.source.pk),
                },
                check_revision=True,
            )
        self.path.write_bytes(self.csv([["CORRECTED", "202610", "new content"]]))
        replacement = register_source(self.master.pk, self.path, "2026-10", actor_id=self.user.pk)
        self.assertNotEqual(replacement.pk, self.source.pk)
        new = draft_services.create_draft(
            self.context,
            self.master.pk,
            {**self.payload(), "period": "2026-10", "source_id": str(replacement.pk)},
        )
        self.assertEqual(new.period, "2026-10")

    def test_published_history_preserved_new_period_revision_uses_next_number(self):
        version = self.make_version()
        rows = list(version.rows.values())
        self.assertEqual(self.post("versions", version).status_code, 204)
        self.assertEqual(list(version.rows.values()), rows)
        self.assertEqual(self.client.get(self.base + "/versions").json()["count"], 0)
        self.assertEqual(home_summary(self.context)["recent_versions"]["total"], 0)
        for suffix in ("", "/rows", "/export"):
            response = self.client.get(f"{self.base}/versions/{version.pk}{suffix}")
            self.assertEqual(response.status_code, 200)
            if not suffix:
                self.assertIsNotNone(response.json()["archived_at"])
        with self.assertRaises(AccessError):
            draft_services.create_draft(
                self.context,
                self.master.pk,
                {**self.payload(), "period": "2026-10", "base_version_id": str(version.pk)},
            )
        self.draft = draft_services.create_draft(
            self.context, self.master.pk, {**self.payload(), "period": "2026-10"}
        )
        replacement = self.make_version()
        self.assertEqual(replacement.version_number, version.version_number + 1)
        self.assertEqual(Version.objects.filter(master=self.master).count(), 2)

    def test_parallel_same_revision_only_one_archive_succeeds(self):
        payload = self.payload()
        barrier = Barrier(2)

        def run():
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                archive_services.archive_source(
                    OperationContext(self.user.pk, self.user.session_epoch, uuid4()),
                    self.master.pk,
                    self.source.pk,
                    payload,
                )
                return 204
            except AccessError as error:
                return error.status
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: run(), range(2)))
        self.assertEqual(sorted(results), [204, 409])
        self.assertEqual(
            AuditEvent.objects.filter(action="master.source.archive", outcome="success").count(), 1
        )

    def test_pending_preview_and_job_commit_fail_after_source_retirement(self):
        preview = import_services.create_preview(
            self.context,
            self.master.pk,
            self.draft.pk,
            {
                "expected_revision": self.draft.revision,
                "mode": "replace",
                "source_id": str(self.source.pk),
            },
        )
        payload = {
            "kind": "import",
            "draft_id": str(self.draft.pk),
            "expected_revision": self.draft.revision,
            "source_id": str(self.source.pk),
        }
        snap = job_operations.snapshot(self.context, self.master.pk, payload)
        before = ImportPreview.objects.count()
        self.assertEqual(self.post("sources", self.source).status_code, 204)
        with self.assertRaises(AccessError) as pending:
            import_services.confirm_preview(
                self.context,
                self.master.pk,
                self.draft.pk,
                preview.pk,
                {
                    "expected_revision": preview.revision,
                    "expected_draft_revision": self.draft.revision,
                    "request_id": str(uuid4()),
                    "confirm_replace": True,
                },
            )
        self.assertEqual(pending.exception.status, 409)
        with self.assertRaises(AccessError), transaction.atomic():
            job_operations.commit(self.context, self.master.pk, payload, snap, {})
        preview.refresh_from_db()
        self.assertEqual(preview.status, "preview")
        self.assertEqual(ImportPreview.objects.count(), before)
        self.assertEqual(self.draft.rows.count(), 0)

    def test_additive_migration_preserves_preexisting_source_version_rows(self):
        version = self.make_version()
        source_hash = self.source.sha256
        rows = list(version.rows.values())
        executor = MigrationExecutor(connection)
        latest = executor.loader.graph.leaf_nodes()
        old = [("maestras", "0007_qualityrulesnapshot_draft_quality_snapshot_and_more")]
        try:
            executor.migrate(old)
            old_apps = executor.loader.project_state(old).apps
            MigrationExecutor(connection).migrate(latest)
            self.source.refresh_from_db()
            version.refresh_from_db()
            for item in (self.source, version):
                self.assertIsNone(item.archived_at)
                self.assertIsNone(item.archived_by_id)
                self.assertEqual(item.archive_reason, "")
            self.assertEqual(self.source.sha256, source_hash)
            self.assertEqual(list(version.rows.values()), rows)
            # A rollback of application images keeps 0008 applied. Old ORM inserts
            # must work without knowing the newly added archive_reason column.
            for model_name, original, changes in (
                ("SourceFile", self.source, {"sha256": "b" * 64}),
                ("Version", version, {"version_number": 99, "request_id": uuid4()}),
            ):
                old_model = old_apps.get_model("maestras", model_name)
                values = {
                    field.attname: getattr(original, field.attname)
                    for field in old_model._meta.concrete_fields
                }
                old_model.objects.create(**{**values, "id": uuid4(), **changes})
        finally:
            MigrationExecutor(connection).migrate(latest)
