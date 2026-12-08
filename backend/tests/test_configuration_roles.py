"""Synthetic role ceilings, assigned-member isolation and historical lifecycle."""

import json
from concurrent.futures import ThreadPoolExecutor
from io import StringIO
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

from django.conf import settings
from django.core.management import call_command
from django.db import IntegrityError, close_old_connections, transaction
from django.test import Client, TransactionTestCase, override_settings
from jsonschema import Draft202012Validator, FormatChecker

from access import account_services, capability_services
from access.access_management_queries import editor_state
from access.access_management_rules import grant_key, permission_dto
from access.access_management_services import confirm_access, preview_access
from access.archive_services import archive_account
from access.authorization import ADMIN_CAPABILITIES, effective_administrators, grants, has
from access.configuration_queries import configuration, effective_grants
from access.context import OperationContext
from access.contracts import contract
from access.errors import AccessError
from access.models import (
    Area,
    AuditEvent,
    Grant,
    LoginSession,
    Master,
    Membership,
    Scope,
    SupervisorAssignment,
    User,
)
from access.profile_queries import authorized_photo
from access.queries import get_account, list_accounts
from access.team_services import assign_supervisor, assignment_state


@override_settings(ALLOWED_HOSTS=["testserver"])
class ConfigurationRoleTests(TransactionTestCase):
    def setUp(self):
        self.scope = Scope.objects.create(name="Synthetic roles")
        self.area = Area.objects.create(scope=self.scope, code="SYN", name="Synthetic")
        self.master = Master.objects.create(scope=self.scope, name="Synthetic resource")
        self.admin = self.user("admin", "administrator")
        self.supervisor = self.user("supervisor", "supervisor")
        self.other_supervisor = self.user("other-supervisor", "supervisor")
        self.member = self.user("member", "operator")
        self.outsider = self.user("outsider", "viewer")
        for user in (self.admin, self.supervisor, self.other_supervisor):
            self.grant_all(user)
        self.ctx = self.context(self.admin)
        self.assignment = SupervisorAssignment.objects.create(
            area=self.area, supervisor=self.supervisor, member=self.member, assigned_by=self.admin
        )

    def user(self, name, role):
        user = User.objects.create_user(
            f"roles-{name}@tfm.test",
            scope=self.scope,
            display_name=f"Synthetic {name}",
            status="active",
        )
        if role != "absent":
            Membership.objects.create(user=user, area=self.area, role=role, created_by=user)
        return user

    def grant_all(self, user):
        for cap in settings.POLICY["capabilities"]:
            Grant.objects.create(
                user=user,
                scope=self.scope,
                resource=self.master if cap.startswith("masters.") else None,
                capability=cap,
                delegable=True,
                granted_by=self.admin,
            )

    def context(self, user):
        user.refresh_from_db()
        return OperationContext(user.pk, user.session_epoch, uuid4())

    def proposal(self, user, **extra):
        user.refresh_from_db()
        return {
            "mode": "permissions",
            "expected_revision": user.access_revision,
            "permissions": [],
            **extra,
        }

    def confirm(self, user, data):
        plan = preview_access(self.context(self.admin), user.pk, data)
        return confirm_access(
            self.context(self.admin), user.pk, {**data, "plan_hash": plan["hash"]}
        )

    def test_scope_id_explicit_and_latent_configuration_filtered(self):
        for role in ("viewer", "operator", None, "absent"):
            user = self.user(str(role), role)
            self.grant_all(user)
            effective = effective_grants(user)
            self.assertTrue(effective)
            self.assertTrue(all(g.capability.startswith("masters.") for g, _ in effective))
            projected = configuration(user, effective)
            self.assertEqual(projected["sections"], ["profile", "security", "own_permissions"])
            if role != "absent":
                self.assertEqual(projected["contexts"][0]["scope_id"], str(self.scope.pk))
                self.assertNotEqual(projected["contexts"][0]["area"]["id"], str(self.scope.pk))
            self.assertTrue(has(user, "masters.read", self.scope.pk, self.master.pk))
            self.assertFalse(has(user, "accounts.read", self.scope.pk))

    def test_supervisor_context_and_sections(self):
        effective = effective_grants(self.supervisor)
        projected = configuration(self.supervisor, effective)
        self.assertEqual(projected["sections"], ["profile", "security", "own_permissions", "users"])
        self.assertEqual(projected["contexts"][0]["users_scope"], "team")
        self.assertEqual(projected["contexts"][0]["supervisor_id"], str(self.supervisor.pk))
        self.assertFalse(
            any(g.capability in ("audit.read", "accounts.create") for g, _ in effective)
        )

    def test_supervisor_list_detail_and_photo_deny_outside_team(self):
        ctx = self.context(self.supervisor)
        self.assertEqual(set(list_accounts(ctx).values_list("pk", flat=True)), {self.member.pk})
        self.assertEqual(get_account(ctx, self.member.pk, "accounts.read").pk, self.member.pk)
        for user in (self.outsider, self.other_supervisor, self.admin):
            with self.assertRaises(AccessError) as error:
                get_account(ctx, user.pk, "accounts.read")
            self.assertEqual(error.exception.status, 404)
            with self.assertRaises(AccessError):
                authorized_photo(ctx, user.pk)

    def test_supervisor_names_only_assigned_and_no_creation(self):
        ctx = self.context(self.supervisor)
        account_services.update_account(
            ctx, self.member.pk, first_name="Synthetic", last_name="Renamed"
        )
        with self.assertRaises(AccessError):
            account_services.update_account(
                ctx, self.outsider.pk, first_name="Outside", last_name="Denied"
            )
        with self.assertRaises(AccessError):
            account_services.create_account(
                ctx,
                email="roles-new@tfm.test",
                scope_id=self.scope.pk,
                first_name="New",
                last_name="Denied",
                delivery=lambda *a: None,
            )
        state = editor_state(ctx, self.member.pk)
        self.assertTrue(state["can_update"])
        self.assertFalse(state["can_update_organization"])

    def test_permission_mode_preserves_null_or_absent_membership_without_reason(self):
        for role in (None, "absent"):
            user = self.user(f"permission-{role}", role)
            before = list(Membership.objects.filter(user=user).values())
            data = self.proposal(
                user,
                permissions=[
                    {
                        "capability": "masters.read",
                        "resource_id": str(self.master.pk),
                        "delegable": False,
                    }
                ],
            )
            self.confirm(user, data)
            self.assertEqual(list(Membership.objects.filter(user=user).values()), before)
            self.assertEqual(grants(user).get().reason, "")

    def test_permission_mode_rejects_organization_fields(self):
        for extra in ({"role": "viewer"}, {"area_id": str(self.area.pk)}):
            with self.assertRaises(AccessError):
                preview_access(self.ctx, self.member.pk, self.proposal(self.member, **extra))

    def test_supervisor_permission_changes_only_masters_and_assigned(self):
        ctx = self.context(self.supervisor)
        data = self.proposal(
            self.member,
            permissions=[
                {
                    "capability": "masters.read",
                    "resource_id": str(self.master.pk),
                    "delegable": False,
                }
            ],
        )
        plan = preview_access(ctx, self.member.pk, data)
        confirm_access(ctx, self.member.pk, {**data, "plan_hash": plan["hash"]})
        with self.assertRaises(AccessError):
            capability_services.grant_capability(
                ctx,
                user_id=self.member.pk,
                scope_id=self.scope.pk,
                resource_id=None,
                capability="accounts.read",
                delegable=False,
            )
        with self.assertRaises(AccessError):
            capability_services.grant_capability(
                ctx,
                user_id=self.outsider.pk,
                scope_id=self.scope.pk,
                resource_id=self.master.pk,
                capability="masters.read",
                delegable=False,
            )

    def test_assignment_reassignment_cas_revisions_and_no_revival(self):
        _, _, _, candidates, _, _ = assignment_state(self.ctx, self.member.pk)
        self.assertEqual(
            set(candidates.values_list("pk", flat=True)),
            {self.supervisor.pk, self.other_supervisor.pk},
        )
        target, assignment = assign_supervisor(
            self.ctx,
            self.member.pk,
            {"expected_revision": 0, "supervisor_id": str(self.other_supervisor.pk)},
        )
        self.assignment.refresh_from_db()
        self.assertIsNotNone(self.assignment.ended_at)
        self.assertEqual(assignment.supervisor_id, self.other_supervisor.pk)
        self.assertEqual(target.access_revision, 1)
        for user in (self.supervisor, self.other_supervisor):
            user.refresh_from_db()
            self.assertGreater(user.session_epoch, 0)
            self.assertGreater(user.access_revision, 0)
        with self.assertRaises(AccessError):
            assign_supervisor(
                self.ctx, self.member.pk, {"expected_revision": 0, "supervisor_id": None}
            )
        self.assertEqual(SupervisorAssignment.objects.filter(ended_at__isnull=True).count(), 1)

    def test_assignment_disallows_self_protected_member_and_supervisor_actor(self):
        for target in (self.admin, self.other_supervisor):
            with self.assertRaises(AccessError):
                assign_supervisor(
                    self.ctx,
                    target.pk,
                    {"expected_revision": 0, "supervisor_id": str(self.supervisor.pk)},
                )
        with self.assertRaises(AccessError):
            assign_supervisor(
                self.context(self.supervisor),
                self.member.pk,
                {"expected_revision": 0, "supervisor_id": str(self.other_supervisor.pk)},
            )

    def test_role_loss_closes_assignments_and_hash_includes_assignment_changes(self):
        data = {
            "expected_revision": 0,
            "area_id": str(self.area.pk),
            "role": "operator",
            "permissions": [
                {
                    "capability": g.capability,
                    "resource_id": str(g.resource_id) if g.resource_id else None,
                    "delegable": g.delegable,
                }
                for g in grants(self.supervisor)
            ],
        }
        plan = preview_access(self.ctx, self.supervisor.pk, data)
        self.assertEqual(len(plan["assignment_closures"]), 1)
        confirm_access(self.ctx, self.supervisor.pk, {**data, "plan_hash": plan["hash"]})
        self.assignment.refresh_from_db()
        self.assertIsNotNone(self.assignment.ended_at)
        self.supervisor.refresh_from_db()
        self.assertGreater(self.supervisor.session_epoch, 0)
        data["expected_revision"] = self.supervisor.access_revision
        data["role"] = "supervisor"
        self.confirm(self.supervisor, data)
        self.assertFalse(SupervisorAssignment.objects.filter(ended_at__isnull=True).exists())

    def test_archive_without_reason_ends_assignment_and_audit_structured(self):
        archive_account(self.ctx, self.member.pk, {"expected_revision": 0})
        self.assignment.refresh_from_db()
        self.assertIsNotNone(self.assignment.ended_at)
        self.assertEqual(AuditEvent.objects.get(action="account.archive").reason, "")
        self.assertEqual(
            AuditEvent.objects.get(action="team.assignment.end").details["assignment_id"],
            str(self.assignment.pk),
        )

    def test_supervisor_six_grants_never_count_as_admin_and_last_role_guard(self):
        Membership.objects.filter(user=self.admin).update(role="viewer")
        self.assertEqual(effective_administrators(grants(self.supervisor)), set())
        # The target is the only real administrator, although supervisors hold all six grants.
        Membership.objects.filter(user=self.member).update(role="administrator")
        self.grant_all(self.member)
        current = list(grants(self.member))
        from access.access_management_rules import protect_final_administrators

        with self.assertRaises(AccessError) as error:
            protect_final_administrators(
                self.member,
                current,
                [],
                set(),
                self.scope.pk,
                final_role="viewer",
                organization_change=True,
            )
        self.assertEqual(error.exception.code, "last_administrator")

    def test_concurrent_assignment_changes_use_same_revision_once(self):
        barrier = Barrier(2, timeout=10)

        def change(supervisor_id):
            close_old_connections()
            try:
                barrier.wait()
                assign_supervisor(
                    self.ctx,
                    self.member.pk,
                    {"expected_revision": 0, "supervisor_id": supervisor_id},
                )
                return "success"
            except AccessError as error:
                return error.code
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [
                pool.submit(change, value) for value in (None, str(self.other_supervisor.pk))
            ]
            self.assertEqual(sorted(f.result(timeout=20) for f in futures), ["conflict", "success"])

    def test_manual_revoke_reason_optional_and_structured(self):
        grant = capability_services.grant_capability(
            self.ctx,
            user_id=self.member.pk,
            scope_id=self.scope.pk,
            resource_id=self.master.pk,
            capability="masters.read",
            delegable=False,
        )
        capability_services.revoke_capability(self.ctx, grant.pk)
        event = AuditEvent.objects.get(action="capability.revoke")
        self.assertEqual(event.reason, "")
        self.assertEqual(event.details["grant_id"], str(grant.pk))

    def test_supervisor_deactivation_closes_leader_assignments_without_revival(self):
        account_services.deactivate_account(self.ctx, self.supervisor.pk, "Synthetic deactivation")
        self.assignment.refresh_from_db()
        self.assertIsNotNone(self.assignment.ended_at)
        account_services.reactivate_account(
            self.ctx, self.supervisor.pk, "Synthetic reactivation", delivery=lambda *a: None
        )
        self.assertFalse(
            SupervisorAssignment.objects.filter(
                supervisor=self.supervisor, ended_at__isnull=True
            ).exists()
        )

    def test_assignment_change_invalidates_existing_supervisor_plan(self):
        data = {
            "expected_revision": 0,
            "area_id": str(self.area.pk),
            "role": "operator",
            "permissions": [permission_dto(grant_key(grant)) for grant in grants(self.supervisor)],
        }
        plan = preview_access(self.ctx, self.supervisor.pk, data)
        assign_supervisor(
            self.ctx,
            self.member.pk,
            {"expected_revision": 0, "supervisor_id": str(self.other_supervisor.pk)},
        )
        with self.assertRaises(AccessError) as error:
            confirm_access(self.ctx, self.supervisor.pk, {**data, "plan_hash": plan["hash"]})
        self.assertEqual(error.exception.code, "conflict")

    def test_outside_team_all_legacy_and_batch_mutations_return_404(self):
        ctx = self.context(self.supervisor)
        grant = Grant.objects.create(
            user=self.outsider,
            scope=self.scope,
            resource=self.master,
            capability="masters.read",
            granted_by=self.admin,
        )
        operations = [
            lambda: account_services.deactivate_account(ctx, self.outsider.pk, "Synthetic denied"),
            lambda: account_services.reactivate_account(
                ctx, self.outsider.pk, "Synthetic denied", delivery=lambda *a: None
            ),
            lambda: account_services.revoke_account_sessions(
                ctx, self.outsider.pk, "Synthetic denied"
            ),
            lambda: account_services.resend_invitation(
                ctx, self.outsider.pk, "Synthetic denied", delivery=lambda *a: None
            ),
            lambda: capability_services.revoke_capability(ctx, grant.pk),
            lambda: preview_access(ctx, self.outsider.pk, self.proposal(self.outsider)),
            lambda: archive_account(ctx, self.outsider.pk, {"expected_revision": 0}),
        ]
        for operation in operations:
            with self.assertRaises(AccessError) as error:
                operation()
            self.assertEqual(error.exception.status, 404)
        self.outsider.refresh_from_db()
        self.assertEqual((self.outsider.status, self.outsider.access_revision), ("active", 0))
        grant.refresh_from_db()
        self.assertIsNone(grant.revoked_at)

    def test_database_assignment_guards_and_failed_audit_are_atomic(self):
        with self.assertRaises(IntegrityError), transaction.atomic():
            SupervisorAssignment.objects.create(
                area=self.area,
                supervisor=self.supervisor,
                member=self.supervisor,
                assigned_by=self.admin,
            )
        with self.assertRaises(IntegrityError), transaction.atomic():
            SupervisorAssignment.objects.create(
                area=self.area,
                supervisor=self.other_supervisor,
                member=self.member,
                assigned_by=self.admin,
            )
        with patch(
            "access.team_services.event", side_effect=RuntimeError("Synthetic audit failure")
        ):
            with self.assertRaises(RuntimeError):
                assign_supervisor(
                    self.ctx, self.member.pk, {"expected_revision": 0, "supervisor_id": None}
                )
        self.assignment.refresh_from_db()
        self.assertIsNone(self.assignment.ended_at)
        self.member.refresh_from_db()
        self.assertEqual(self.member.access_revision, 0)

    def test_http_me_team_assignment_and_permission_mode_match_live_contract(self):
        client = Client(enforce_csrf_checks=True)
        client.force_login(self.admin)
        LoginSession.objects.create(
            key=client.session.session_key, user=self.admin, epoch=self.admin.session_epoch
        )
        client.get("/api/v1/auth/csrf")
        document = contract()

        def validate(response, path, method):
            self.assertEqual(response.status_code, 200, response.content)
            schema = document["paths"][path][method]["responses"]["200"]["content"][
                "application/json"
            ]["schema"]
            Draft202012Validator(
                {**schema, "components": document["components"]}, format_checker=FormatChecker()
            ).validate(response.json())
            return response.json()

        validate(client.get("/api/v1/auth/me"), "/auth/me", "get")
        path = f"/api/v1/users/{self.member.pk}/team-assignment"
        validate(client.get(path), "/users/{id}/team-assignment", "get")
        headers = {"HTTP_X_CSRFTOKEN": client.cookies["tfm_csrftoken"].value}
        response = client.post(
            path,
            json.dumps({"expected_revision": 0, "supervisor_id": str(self.other_supervisor.pk)}),
            content_type="application/json",
            **headers,
        )
        state = validate(response, "/users/{id}/team-assignment", "post")
        proposal = {
            "mode": "permissions",
            "expected_revision": state["revision"],
            "permissions": [],
        }
        base = f"/api/v1/users/{self.member.pk}/access-management"
        preview = client.post(
            base + "/preview", json.dumps(proposal), content_type="application/json", **headers
        )
        plan = validate(preview, "/users/{id}/access-management/preview", "post")
        response = client.post(
            base + "/confirm",
            json.dumps({**proposal, "plan_hash": plan["plan_hash"]}),
            content_type="application/json",
            **headers,
        )
        validate(response, "/users/{id}/access-management/confirm", "post")

    def test_transition_is_readonly_by_default_atomic_and_idempotent(self):
        from access.management.commands.transition_authorized_configuration_admin import (
            ACCOUNT_ID,
            EXPECTED_SCOPES,
        )

        scope = Scope.objects.create(id=EXPECTED_SCOPES["COM"], name="Synthetic COM transition")
        other = Scope.objects.create(id=EXPECTED_SCOPES["STC"], name="Synthetic STC transition")
        areas = [
            Area.objects.create(scope=item, code=code, name=code)
            for code, item in (("COM", scope), ("STC", other))
        ]
        user = User.objects.create_user(
            "bootstrap@tfm.test",
            id=ACCOUNT_ID,
            scope=scope,
            status="active",
            display_name="Synthetic authorized transition",
        )
        member = Membership.objects.create(user=user, area=areas[0], role=None, created_by=user)
        for item in (scope, other):
            for cap in ADMIN_CAPABILITIES:
                Grant.objects.create(
                    user=user, scope=item, capability=cap, delegable=True, granted_by=user
                )
        before = list(grants(user).order_by("id").values())
        call_command("transition_authorized_configuration_admin", stdout=StringIO())
        self.assertEqual(Membership.objects.filter(user=user).count(), 1)
        self.assertFalse(
            AuditEvent.objects.filter(action="membership.authorized.transition").exists()
        )
        call_command("transition_authorized_configuration_admin", apply=True, stdout=StringIO())
        member.refresh_from_db()
        self.assertIsNotNone(member.ended_at)
        self.assertEqual(
            Membership.objects.filter(
                user=user, role="administrator", ended_at__isnull=True
            ).count(),
            2,
        )
        user.refresh_from_db()
        self.assertEqual(user.scope_id, scope.pk)
        self.assertEqual(list(grants(user).order_by("id").values()), before)
        revision, epoch = user.access_revision, user.session_epoch
        count = AuditEvent.objects.count()
        call_command("transition_authorized_configuration_admin", apply=True, stdout=StringIO())
        user.refresh_from_db()
        self.assertEqual(
            (user.access_revision, user.session_epoch, AuditEvent.objects.count()),
            (revision, epoch, count),
        )

    def supervisor_client(self):
        client = Client(enforce_csrf_checks=True)
        self.supervisor.refresh_from_db()
        client.force_login(self.supervisor)
        LoginSession.objects.create(
            key=client.session.session_key,
            user=self.supervisor,
            epoch=self.supervisor.session_epoch,
        )
        client.get("/api/v1/auth/csrf")
        return client

    def post_json(self, client, path, data):
        return client.post(
            path,
            json.dumps(data),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
        )

    def test_http_management_without_permission_read_has_no_grant_or_option_leak(self):
        Grant.objects.create(
            user=self.member,
            scope=self.scope,
            resource=self.master,
            capability="masters.read",
            granted_by=self.admin,
        )
        Grant.objects.filter(user=self.supervisor, capability="capabilities.read").delete()
        client = self.supervisor_client()
        base = f"/api/v1/users/{self.member.pk}/access-management"
        response = client.get(base)
        self.assertEqual(response.status_code, 200, response.content)
        state = response.json()
        for field in ("permissions", "manageable_areas", "role_templates"):
            self.assertEqual(state[field], [])
        self.assertIn("update_names", state["available_actions"])
        self.assertIn("archive", state["available_actions"])
        self.assertNotIn("preview", state["available_actions"])
        self.assertNotIn("confirm", state["available_actions"])
        response = self.post_json(client, base + "/preview", self.proposal(self.member))
        self.assertEqual(response.status_code, 404)
        self.member.refresh_from_db()
        self.assertEqual(self.member.access_revision, 0)

        response = client.patch(
            f"/api/v1/users/{self.member.pk}",
            json.dumps({"first_name": "Authorized", "last_name": "Names"}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 200, response.content)
        response = self.post_json(
            client, f"/api/v1/users/{self.member.pk}/archive", {"expected_revision": 1}
        )
        self.assertEqual(response.status_code, 200, response.content)

    def test_http_permission_mutator_without_name_edit_can_confirm_assigned_only(self):
        Grant.objects.filter(user=self.supervisor, capability="accounts.update").delete()
        client = self.supervisor_client()
        base = f"/api/v1/users/{self.member.pk}/access-management"
        state = client.get(base).json()
        self.assertIn("preview", state["available_actions"])
        self.assertIn("confirm", state["available_actions"])
        self.assertNotIn("update_names", state["available_actions"])
        self.assertNotIn("update_organization", state["available_actions"])
        data = self.proposal(
            self.member,
            permissions=[
                {
                    "capability": "masters.read",
                    "resource_id": str(self.master.pk),
                    "delegable": False,
                }
            ],
        )
        response = self.post_json(client, base + "/preview", data)
        self.assertEqual(response.status_code, 200, response.content)
        response = self.post_json(
            client, base + "/confirm", {**data, "plan_hash": response.json()["plan_hash"]}
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertTrue(grants(self.member).filter(capability="masters.read").exists())
        response = client.patch(
            f"/api/v1/users/{self.member.pk}",
            json.dumps({"first_name": "Denied", "last_name": "Names"}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 404)
        organization = {
            "expected_revision": 1,
            "area_id": str(self.area.pk),
            "role": "administrator",
            "permissions": [],
        }
        self.assertEqual(self.post_json(client, base + "/preview", organization).status_code, 404)
        outside = f"/api/v1/users/{self.outsider.pk}/access-management/preview"
        self.assertEqual(
            self.post_json(client, outside, self.proposal(self.outsider)).status_code, 404
        )

    def test_http_pure_permission_reader_cannot_preview_or_confirm_noop(self):
        Grant.objects.filter(
            user=self.supervisor,
            capability__in=["accounts.update", "capabilities.grant", "capabilities.revoke"],
        ).delete()
        client = self.supervisor_client()
        base = f"/api/v1/users/{self.member.pk}/access-management"
        response = client.get(base)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertNotIn("preview", response.json()["available_actions"])
        self.assertNotIn("confirm", response.json()["available_actions"])
        data = self.proposal(self.member)
        self.assertEqual(self.post_json(client, base + "/preview", data).status_code, 403)
        self.assertEqual(
            self.post_json(client, base + "/confirm", {**data, "plan_hash": "0" * 64}).status_code,
            403,
        )
        self.member.refresh_from_db()
        self.assertEqual(self.member.access_revision, 0)
        self.assertFalse(
            AuditEvent.objects.filter(account=self.member, action="account.access.change").exists()
        )
