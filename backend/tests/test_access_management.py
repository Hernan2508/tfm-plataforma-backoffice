"""Scoped administrative plans, CAS/deltas, history and logical archive."""

import json
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier, Event
from unittest.mock import patch
from uuid import uuid4

from django.conf import settings
from django.contrib.sessions.models import Session
from django.db import close_old_connections, connection
from django.db.migrations.executor import MigrationExecutor
from django.test import Client, TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from jsonschema import Draft202012Validator, FormatChecker

from access import account_services, capability_services, clock
from access.access_management_queries import editor_state
from access.access_management_rules import protect_final_administrators
from access.access_management_services import confirm_access, preview_access
from access.archive_services import archive_account
from access.audit import event as real_audit_event
from access.context import OperationContext
from access.contracts import contract
from access.errors import AccessError
from access.models import (
    Area,
    AuditEvent,
    Grant,
    Link,
    LoginSession,
    Master,
    Membership,
    Scope,
    User,
)
from access.queries import list_accounts
from access.tokens import issue_link


class AccessManagementMigrationTests(TransactionTestCase):
    def test_additive_metadata_and_active_membership_constraint_preserve_legacy_records(self):
        from access.models import ProfilePhoto
        from maestras.models import Maestra

        executor = MigrationExecutor(connection)
        latest = executor.loader.graph.leaf_nodes()
        old = [("access", "0007_loginsession_remember_me")]
        executor.migrate(old)
        try:
            apps = executor.loader.project_state(old).apps
            scope = apps.get_model("access", "Scope").objects.create(
                name="management-migration-synthetic"
            )
            user = apps.get_model("access", "User").objects.create(
                email="management-migration@tfm.test",
                display_name="Legado sintético",
                password="!synthetic-unusable",
                scope=scope,
                status="active",
            )
            area = apps.get_model("access", "Area").objects.create(
                scope=scope, code="MIGR", name="Migration synthetic"
            )
            member = apps.get_model("access", "Membership").objects.create(
                user=user, area=area, role=None, created_by=user
            )
            resources = [
                apps.get_model("access", "Master").objects.create(
                    scope=scope, name=f"Synthetic resource {n}"
                )
                for n in range(2)
            ]
            ids = []
            for resource in resources:
                for cap in settings.POLICY["capabilities"]:
                    if cap.startswith("masters."):
                        ids.append(
                            apps.get_model("access", "Grant")
                            .objects.create(
                                user=user,
                                scope=scope,
                                resource=resource,
                                capability=cap,
                                delegable=True,
                                granted_by=user,
                                reason="Synthetic historical grant",
                            )
                            .pk
                        )
            audit = apps.get_model("access", "AuditEvent").objects.create(
                actor=user, account=user, scope=scope, action="migration.history", outcome="success"
            )
            session = apps.get_model("access", "LoginSession").objects.create(
                key=uuid4().hex,
                user=user,
                epoch=0,
                remember_me=True,
                remember_expires_at=clock.now() + timedelta(days=7),
            )
            photo = apps.get_model("access", "ProfilePhoto").objects.create(
                user=user, content=b"synthetic-preserved-bytes"
            )
            master = Maestra.objects.create(
                resource_id=resources[0].pk,
                scope_id=scope.pk,
                kind="backs_agrupados",
                responsible_id=user.pk,
            )
            MigrationExecutor(connection).migrate(latest)
            migrated = User.objects.get(pk=user.pk)
            self.assertEqual(
                (migrated.access_revision, migrated.archived_at, migrated.archived_by_id),
                (0, None, None),
            )
            self.assertEqual(
                (migrated.scope_id, migrated.display_name, migrated.password),
                (scope.pk, user.display_name, user.password),
            )
            self.assertEqual(
                Grant.objects.filter(pk__in=ids, revoked_at__isnull=True, delegable=True).count(),
                14,
            )
            self.assertIsNone(Membership.objects.get(pk=member.pk).ended_at)
            self.assertIsNone(Membership.objects.get(pk=member.pk).role)
            self.assertTrue(AuditEvent.objects.filter(pk=audit.pk).exists())
            self.assertEqual(
                LoginSession.objects.get(pk=session.pk).remember_expires_at,
                session.remember_expires_at,
            )
            self.assertEqual(
                bytes(ProfilePhoto.objects.get(pk=photo.pk).content), b"synthetic-preserved-bytes"
            )
            master.refresh_from_db()
            self.assertEqual((master.pk, master.responsible_id), (resources[0].pk, user.pk))
        finally:
            MigrationExecutor(connection).migrate(latest)


@override_settings(
    ALLOWED_HOSTS=["testserver"], PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"]
)
class AccessManagementTests(TransactionTestCase):
    def test_archived_filters_actions_delegation_and_restore_require_real_authority(self):
        client = self.session_client()
        url = f"/api/v1/users/{self.target.pk}/access-management"
        data = client.get(url).json()
        for template in data["role_templates"]:
            if template["role"] == "administrator":
                self.assertIn("capabilities.grant", template["delegable_capabilities"])
            else:
                self.assertEqual(template["delegable_capabilities"], [])
        Grant.objects.filter(user=self.actor, scope=self.a, capability="accounts.update").delete()
        actions = client.get(url).json()["available_actions"]
        self.assertIn("confirm", actions)
        self.assertNotIn("update_names", actions)
        self.assertNotIn("update_organization", actions)
        denied = self.post(client, "access-management/preview", self.proposal())
        self.assertEqual(denied.status_code, 404)
        permissions = self.proposal()
        permissions.pop("area_id")
        permissions.pop("role")
        permissions["mode"] = "permissions"
        allowed = self.post(client, "access-management/preview", permissions)
        self.assertEqual(allowed.status_code, 200, allowed.content)
        confirmed = self.post(
            client,
            "access-management/confirm",
            {**permissions, "plan_hash": allowed.json()["plan_hash"]},
        )
        self.assertEqual(confirmed.status_code, 200, confirmed.content)
        self.assertIn("archive", actions)
        response = self.post(
            client,
            "archive",
            {"expected_revision": confirmed.json()["revision"], "reason": "Synthetic HTTP archive"},
        )
        self.assertEqual(response.status_code, 200)
        self.validate("User", response.json())
        self.assertEqual(
            client.get("/api/v1/users/summary", {"search": self.target.email}).json()["total"], 0
        )
        self.assertEqual(
            client.get(
                "/api/v1/users/summary", {"search": self.target.email, "archived": "only"}
            ).json()["total"],
            1,
        )
        self.assertEqual(client.get("/api/v1/users?archived=all&archived=only").status_code, 400)
        partial = User.objects.create_user(
            "management-restore-only@tfm.test",
            display_name="Restore only synthetic",
            scope=self.a,
            status="active",
        )
        Grant.objects.create(
            user=partial,
            scope=self.a,
            capability="accounts.reactivate",
            granted_by=self.actor,
            reason="Synthetic narrow authority",
        )
        context = OperationContext(partial.pk, partial.session_epoch, uuid4())
        with self.assertRaises(AccessError):
            account_services.reactivate_account(
                context, self.target.pk, "Synthetic denied restore", delivery=lambda *a: None
            )
        self.target.refresh_from_db()
        self.assertIsNotNone(self.target.archived_at)

    def test_archive_final_audit_failure_rolls_back_and_invalid_preview_is_read_only(self):
        client = self.session_client()
        before = AuditEvent.objects.count()
        response = self.post(client, "access-management/preview", {**self.proposal(), "role": None})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(AuditEvent.objects.count(), before)
        self.session_client(self.target)
        with patch("access.archive_services.event", side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                archive_account(
                    self.context,
                    self.target.pk,
                    {"expected_revision": 0, "reason": "Synthetic archive rollback"},
                )
        self.target.refresh_from_db()
        self.grant.refresh_from_db()
        self.assertEqual(
            (self.target.status, self.target.archived_at, self.target.access_revision),
            ("active", None, 0),
        )
        self.assertIsNone(self.grant.revoked_at)
        self.assertTrue(
            LoginSession.objects.filter(user=self.target, revoked_at__isnull=True).exists()
        )

    def test_current_master_responsibility_uses_public_boundary_and_only_blocks_move(self):
        from maestras.draft_services import assign_responsible
        from maestras.models import Maestra

        master = Maestra.objects.create(
            resource=self.master, scope_id=self.a.pk, kind="backs_agrupados"
        )
        assign_responsible(
            self.context, master.pk, expected_revision=0, responsible_id=self.target.pk
        )
        with self.assertRaises(AccessError):
            preview_access(self.context, self.target.pk, self.proposal(moving=True))
        saved = self.confirm(self.proposal(edit=False))
        master.refresh_from_db()
        self.assertEqual(master.responsible_id, saved.pk)

    def test_stale_legacy_mutation_rechecks_scope_after_concurrent_move(self):
        origin = User.objects.create_user(
            "management-origin-only@tfm.test",
            display_name="Origin synthetic",
            scope=self.a,
            status="active",
        )
        Grant.objects.create(
            user=origin,
            scope=self.a,
            capability="accounts.update",
            granted_by=self.actor,
            reason="Synthetic origin mutation",
        )
        origin_context = OperationContext(origin.pk, origin.session_epoch, uuid4())
        Membership.objects.create(
            user=origin, area=self.area, role="administrator", created_by=self.actor
        )
        observed, release = Event(), Event()
        original = account_services.get_account

        def held(*args, **kwargs):
            account = original(*args, **kwargs)
            observed.set()
            if not release.wait(timeout=10):
                raise RuntimeError("Synthetic synchronization timeout")
            return account

        def mutate():
            close_old_connections()
            try:
                try:
                    account_services.update_account(
                        origin_context,
                        self.target.pk,
                        first_name="Not allowed",
                        last_name="Destination",
                    )
                    return 200
                except AccessError as error:
                    return error.status
            finally:
                close_old_connections()

        with (
            patch("access.account_services.get_account", side_effect=held),
            ThreadPoolExecutor(max_workers=1) as pool,
        ):
            result = pool.submit(mutate)
            self.assertTrue(observed.wait(timeout=10))
            try:
                self.confirm(self.proposal(moving=True))
            finally:
                release.set()
            self.assertEqual(result.result(timeout=10), 404)
        self.target.refresh_from_db()
        self.assertEqual(
            (self.target.scope_id, self.target.first_name, self.target.display_name),
            (self.b.pk, "", "Usuario sintético"),
        )

    def setUp(self):
        self.a = Scope.objects.create(name="management-a")
        self.b = Scope.objects.create(name="management-b")
        self.c = Scope.objects.create(name="management-private")
        self.area = Area.objects.create(scope=self.a, code="COM", name="COM")
        self.other_area = Area.objects.create(scope=self.b, code="STC", name="STC")
        Area.objects.create(scope=self.c, code="PRIVATE", name="Private synthetic")
        self.actor = User.objects.create_user(
            "management-admin@tfm.test",
            display_name="Admin sintético",
            scope=self.a,
            status="active",
        )
        self.target = User.objects.create_user(
            "management-user@tfm.test",
            display_name="Usuario sintético",
            scope=self.a,
            status="active",
        )
        self.member = Membership.objects.create(
            user=self.target, area=self.area, role=None, created_by=self.actor
        )
        self.master = Master.objects.create(scope=self.a, name="Maestra sintética visible")
        self.other_master = Master.objects.create(scope=self.b, name="Maestra sintética destino")
        self.hidden_master = Master.objects.create(scope=self.a, name="No delegable sintética")
        for scope, resource in ((self.a, self.master), (self.b, self.other_master)):
            for cap in settings.POLICY["capabilities"]:
                Grant.objects.create(
                    user=self.actor,
                    scope=scope,
                    resource=resource if cap.startswith("masters.") else None,
                    capability=cap,
                    delegable=True,
                    granted_by=self.actor,
                    reason="Synthetic administrative setup",
                )
        self.grant = Grant.objects.create(
            user=self.target,
            scope=self.a,
            resource=self.master,
            capability="masters.read",
            delegable=False,
            granted_by=self.actor,
            reason="Synthetic original access",
        )
        for area in (self.area, self.other_area):
            Membership.objects.create(
                user=self.actor, area=area, role="administrator", created_by=self.actor
            )
        self.context = OperationContext(self.actor.pk, self.actor.session_epoch, uuid4())

    def proposal(self, *, moving=False, edit=True):
        self.target.refresh_from_db()
        resource = self.other_master if moving else self.master
        permissions = [
            {"capability": "masters.read", "resource_id": str(resource.pk), "delegable": False}
        ]
        if edit:
            permissions.append(
                {"capability": "masters.edit", "resource_id": str(resource.pk), "delegable": False}
            )
        return {
            "expected_revision": self.target.access_revision,
            "area_id": str((self.other_area if moving else self.area).pk),
            "role": "operator",
            "permissions": permissions,
            "reason": "Synthetic reviewed plan",
        }

    def confirm(self, data):
        plan = preview_access(self.context, self.target.pk, data)
        return confirm_access(self.context, self.target.pk, {**data, "plan_hash": plan["hash"]})

    def session_client(self, user=None):
        user = user or self.actor
        client = Client(enforce_csrf_checks=True)
        client.force_login(user)
        LoginSession.objects.create(
            key=client.session.session_key,
            user=user,
            epoch=user.session_epoch,
            remember_me=True,
            remember_expires_at=clock.now() + timedelta(days=7),
        )
        client.get("/api/v1/auth/csrf")
        return client

    def post(self, client, suffix, data):
        return client.post(
            f"/api/v1/users/{self.target.pk}/{suffix}",
            json.dumps(data),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
        )

    def validate(self, name, data):
        document = contract()
        Draft202012Validator(
            {"$ref": "#/components/schemas/" + name, "components": document["components"]},
            format_checker=FormatChecker(),
        ).validate(data)

    def test_preview_is_deterministic_read_only_and_http_dtos_match_contract(self):
        client = self.session_client()
        before = (
            AuditEvent.objects.count(),
            Grant.objects.count(),
            Membership.objects.count(),
            User.objects.get(pk=self.target.pk).access_revision,
        )
        data = self.proposal()
        first = self.post(client, "access-management/preview", data)
        self.assertEqual(first.status_code, 200)
        self.validate("AccessManagementPreview", first.json())
        self.assertEqual(
            self.post(client, "access-management/preview", data).json()["plan_hash"],
            first.json()["plan_hash"],
        )
        self.assertEqual(
            (
                AuditEvent.objects.count(),
                Grant.objects.count(),
                Membership.objects.count(),
                User.objects.get(pk=self.target.pk).access_revision,
            ),
            before,
        )
        self.assertEqual(len(first.json()["effects"]["grants_to_add"]), 1)
        self.assertEqual(first.json()["effects"]["grants_to_revoke"], [])
        result = self.post(
            client, "access-management/confirm", {**data, "plan_hash": first.json()["plan_hash"]}
        )
        self.assertEqual(result.status_code, 200)
        self.validate("AccessManagementResult", result.json())
        self.assertEqual(result.json()["revision"], 1)
        self.assertEqual(
            self.post(
                client,
                "access-management/confirm",
                {**data, "plan_hash": first.json()["plan_hash"]},
            ).status_code,
            409,
        )

    def test_explicit_delta_keeps_grant_ids_and_permissions_do_not_touch_identity_timestamp(self):
        before = self.target.updated_at
        saved = self.confirm(self.proposal())
        self.grant.refresh_from_db()
        self.assertIsNone(self.grant.revoked_at)
        self.assertEqual(Grant.objects.filter(user=self.target, revoked_at__isnull=True).count(), 2)
        self.assertEqual(saved.updated_at, before)
        self.member.refresh_from_db()
        self.assertIsNotNone(self.member.ended_at)
        active = Membership.objects.get(user=self.target, ended_at__isnull=True)
        self.assertEqual(active.role, "operator")
        self.assertEqual(saved.scope_id, self.a.pk)

    def test_area_move_revokes_source_and_sessions_and_keeps_membership_history(self):
        client = self.session_client(self.target)
        key = client.cookies[settings.SESSION_COOKIE_NAME].value
        issue_link(self.target, "reset")
        saved = self.confirm(self.proposal(moving=True))
        self.assertEqual(saved.scope_id, self.b.pk)
        self.member.refresh_from_db()
        self.assertIsNotNone(self.member.ended_at)
        self.grant.refresh_from_db()
        self.assertIsNotNone(self.grant.revoked_at)
        self.assertEqual(
            {g.scope_id for g in Grant.objects.filter(user=self.target, revoked_at__isnull=True)},
            {self.b.pk},
        )
        self.assertEqual(
            Membership.objects.get(user=self.target, ended_at__isnull=True).area_id,
            self.other_area.pk,
        )
        self.assertFalse(Session.objects.filter(pk=key).exists())
        self.assertFalse(Link.objects.filter(user=self.target, consumed_at__isnull=True).exists())
        self.assertEqual(client.get("/api/v1/auth/me").status_code, 403)

    def test_foreign_targets_self_and_missing_action_permission_are_denied(self):
        foreign = User.objects.create_user(
            "management-foreign@tfm.test",
            display_name="Privado sintético",
            scope=self.c,
            status="active",
        )
        for pk in (foreign.pk, uuid4()):
            with self.assertRaises(AccessError) as error:
                editor_state(self.context, pk)
            self.assertEqual(error.exception.status, 404)
        with self.assertRaises(AccessError) as error:
            editor_state(self.context, self.actor.pk)
        self.assertEqual(error.exception.status, 403)
        Grant.objects.filter(user=self.actor, capability="accounts.update", scope=self.a).delete()
        with self.assertRaises(AccessError):
            preview_access(self.context, self.target.pk, self.proposal())
        Grant.objects.filter(
            user=self.actor, capability="accounts.deactivate", scope=self.a
        ).delete()
        with self.assertRaises(AccessError):
            archive_account(
                self.context,
                self.target.pk,
                {"expected_revision": 0, "reason": "Synthetic denied archive"},
            )

    def test_missing_delegation_invalid_resources_and_duplicate_permissions_are_rejected(self):
        data = self.proposal()
        Grant.objects.filter(
            user=self.actor, capability="masters.edit", resource=self.master
        ).update(delegable=False)
        with self.assertRaises(AccessError):
            preview_access(self.context, self.target.pk, data)
        Grant.objects.filter(
            user=self.actor, capability="masters.read", resource=self.master
        ).update(delegable=False)
        client = self.session_client()
        actions = client.get(f"/api/v1/users/{self.target.pk}/access-management").json()[
            "available_actions"
        ]
        self.assertNotIn("archive", actions)
        with self.assertRaises(AccessError):
            archive_account(
                self.context,
                self.target.pk,
                {"expected_revision": 0, "reason": "Synthetic revoke authority missing"},
            )
        for permission in (
            {"capability": "masters.read", "resource_id": None, "delegable": False},
            {
                "capability": "masters.read",
                "resource_id": str(self.other_master.pk),
                "delegable": False,
            },
        ):
            with self.assertRaises(AccessError):
                preview_access(self.context, self.target.pk, {**data, "permissions": [permission]})
        duplicate = data["permissions"][0]
        with self.assertRaises(AccessError):
            preview_access(
                self.context,
                self.target.pk,
                {**data, "permissions": [duplicate, {**duplicate, "delegable": True}]},
            )

    def test_move_is_blocked_for_other_scopes_multiple_memberships_and_responsibility(self):
        extra = Grant.objects.create(
            user=self.target,
            scope=self.c,
            capability="accounts.read",
            granted_by=self.actor,
            reason="Synthetic external access",
        )
        with self.assertRaises(AccessError):
            preview_access(self.context, self.target.pk, self.proposal(moving=True))
        extra.delete()
        member = Membership.objects.create(
            user=self.target, area=self.other_area, created_by=self.actor
        )
        with self.assertRaises(AccessError):
            preview_access(self.context, self.target.pk, self.proposal(moving=True))
        member.delete()
        with patch(
            "access.access_management_services.has_current_responsibility", return_value=True
        ):
            with self.assertRaises(AccessError):
                preview_access(self.context, self.target.pk, self.proposal(moving=True))
            with self.assertRaises(AccessError):
                archive_account(
                    self.context,
                    self.target.pk,
                    {"expected_revision": 0, "reason": "Synthetic blocked archive"},
                )
            saved = self.confirm(self.proposal(edit=False))
            self.assertEqual(saved.access_revision, 1)

    def test_existing_grant_and_state_mutations_invalidate_preview_revision(self):
        client = self.session_client(self.target)
        key = client.cookies[settings.SESSION_COOKIE_NAME].value
        issue_link(self.target, "reset")
        data = self.proposal()
        plan = preview_access(self.context, self.target.pk, data)
        new = capability_services.grant_capability(
            self.context,
            user_id=self.target.pk,
            scope_id=self.a.pk,
            resource_id=self.master.pk,
            capability="masters.export",
            delegable=False,
            reason="Synthetic concurrent grant",
        )
        self.assertFalse(Session.objects.filter(pk=key).exists())
        self.assertFalse(Link.objects.filter(user=self.target, consumed_at__isnull=True).exists())
        with self.assertRaises(AccessError) as error:
            confirm_access(self.context, self.target.pk, {**data, "plan_hash": plan["hash"]})
        self.assertEqual(error.exception.status, 409)
        capability_services.revoke_capability(self.context, new.pk, "Synthetic revoke")
        self.target.refresh_from_db()
        self.assertEqual(self.target.access_revision, 2)
        account_services.deactivate_account(self.context, self.target.pk, "Synthetic deactivate")
        self.target.refresh_from_db()
        self.assertEqual(self.target.access_revision, 3)
        account_services.reactivate_account(
            self.context, self.target.pk, "Synthetic reactivate", delivery=lambda *a: None
        )
        self.target.refresh_from_db()
        self.assertEqual(self.target.access_revision, 4)

    def test_hash_payload_authority_and_new_session_changes_are_detected(self):
        data = self.proposal()
        plan = preview_access(self.context, self.target.pk, data)
        for changed in (
            {**data, "reason": "Different reviewed reason"},
            {**data, "role": "viewer"},
        ):
            with self.assertRaises(AccessError):
                confirm_access(self.context, self.target.pk, {**changed, "plan_hash": plan["hash"]})
        self.session_client(self.target)
        with self.assertRaises(AccessError):
            confirm_access(self.context, self.target.pk, {**data, "plan_hash": plan["hash"]})

    def test_failed_audit_rolls_back_all_organization_permission_and_revocation_changes(self):
        client = self.session_client(self.target)
        key = client.cookies[settings.SESSION_COOKIE_NAME].value
        data = self.proposal(moving=True)
        plan = preview_access(self.context, self.target.pk, data)

        def fail_final(context, action, *args, **kwargs):
            if action == "account.access.change":
                raise RuntimeError("Synthetic final audit failure")
            return real_audit_event(context, action, *args, **kwargs)

        with patch("access.access_management_services.event", side_effect=fail_final):
            with self.assertRaises(RuntimeError):
                confirm_access(self.context, self.target.pk, {**data, "plan_hash": plan["hash"]})
        self.target.refresh_from_db()
        self.member.refresh_from_db()
        self.grant.refresh_from_db()
        self.assertEqual((self.target.scope_id, self.target.access_revision), (self.a.pk, 0))
        self.assertIsNone(self.member.ended_at)
        self.assertIsNone(self.grant.revoked_at)
        self.assertTrue(Session.objects.filter(pk=key).exists())

    def test_archive_restore_preserves_history_and_does_not_restore_grants(self):
        from access.models import ProfilePhoto
        from access.profile_photos import normalize_photo
        from tests.test_profile_photos import raster_bytes

        photo = ProfilePhoto.objects.create(
            user=self.target, content=normalize_photo(raster_bytes((8, 8)))
        )
        pixels = bytes(photo.content)
        client = self.session_client(self.target)
        issue_link(self.target, "reset")
        identity = (self.target.email, self.target.display_name, self.target.password)
        saved = archive_account(
            self.context,
            self.target.pk,
            {"expected_revision": 0, "reason": "Synthetic logical archive"},
        )
        self.assertEqual((saved.status, saved.archived_by_id), ("inactive", self.actor.pk))
        self.assertIsNotNone(saved.archived_at)
        self.assertEqual((saved.email, saved.display_name, saved.password), identity)
        self.assertTrue(Membership.objects.filter(pk=self.member.pk).exists())
        self.assertEqual(client.get("/api/v1/auth/me").status_code, 403)
        self.assertFalse(Grant.objects.filter(user=saved, revoked_at__isnull=True).exists())
        self.assertEqual(list_accounts(self.context, search=saved.email).count(), 0)
        self.assertEqual(
            list_accounts(self.context, search=saved.email, archived="only").count(), 1
        )
        restored = account_services.reactivate_account(
            self.context, saved.pk, "Synthetic restore", delivery=lambda *a: None
        )
        self.assertEqual((restored.status, restored.archived_at), ("pending", None))
        self.assertFalse(Grant.objects.filter(user=saved, revoked_at__isnull=True).exists())
        self.assertEqual(
            AuditEvent.objects.filter(action="account.archive", account=saved).count(), 1
        )
        self.assertEqual(bytes(ProfilePhoto.objects.get(pk=photo.pk).content), pixels)

    def test_last_administrator_is_protected_by_combination_of_final_grants(self):
        Membership.objects.create(
            user=self.target,
            area=Area.objects.get(scope=self.c),
            role="administrator",
            created_by=self.actor,
        )
        for cap in (
            "accounts.read",
            "accounts.create",
            "accounts.reactivate",
            "capabilities.read",
            "capabilities.grant",
            "capabilities.revoke",
        ):
            Grant.objects.create(
                user=self.target,
                scope=self.c,
                capability=cap,
                delegable=True,
                granted_by=self.actor,
                reason="Synthetic last admin",
            )
        current = list(Grant.objects.filter(user=self.target, revoked_at__isnull=True))
        removals = [
            g for g in current if g.scope_id == self.c.pk and g.capability == "accounts.read"
        ]
        with self.assertRaises(AccessError) as error:
            protect_final_administrators(self.target, current, removals, set(), self.c.pk)
        self.assertEqual(error.exception.code, "last_administrator")

    def test_options_are_scoped_templates_revisable_and_queries_constant(self):
        from maestras.models import Maestra

        for resource in (self.master, self.other_master):
            Maestra.objects.create(
                resource=resource, scope_id=resource.scope_id, kind="matriz_unica", synthetic=False
            )
        with CaptureQueriesContext(connection) as first:
            state = editor_state(self.context, self.target.pk)
        for i in range(20):
            Master.objects.create(scope=self.a, name=f"Synthetic hidden {i}")
        with CaptureQueriesContext(connection) as second:
            again = editor_state(self.context, self.target.pk)
        self.assertEqual(len(first), len(second))
        self.assertLessEqual(len(second), 9)
        self.assertEqual(len(state["areas"]), 2)
        self.assertEqual(
            {r["id"] for a in again["areas"] for r in a["resources"]},
            {str(self.master.pk), str(self.other_master.pk)},
        )
        self.assertTrue(all(p["delegable"] for a in again["areas"] for p in a["permissions"]))
        client = self.session_client()
        response = client.get(f"/api/v1/users/{self.target.pk}/access-management")
        self.assertEqual(response.status_code, 200)
        self.validate("AccessManagement", response.json())

    def test_concurrent_confirmation_has_single_revision_winner(self):
        data = self.proposal()
        plan = preview_access(self.context, self.target.pk, data)
        barrier = Barrier(2)

        def run():
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                try:
                    confirm_access(
                        self.context, self.target.pk, {**data, "plan_hash": plan["hash"]}
                    )
                    return 200
                except AccessError as error:
                    return error.status
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: run(), range(2)))
        self.assertEqual(sorted(results), [200, 409])
        self.target.refresh_from_db()
        self.assertEqual(self.target.access_revision, 1)
        self.assertEqual(
            Membership.objects.filter(user=self.target, ended_at__isnull=True).count(), 1
        )
