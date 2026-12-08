"""Selected-area access edits preserve administrative origin and other areas."""

import json
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

from django.conf import settings
from django.db import close_old_connections
from django.test import Client, TransactionTestCase, override_settings
from jsonschema import Draft202012Validator, FormatChecker

from access import clock
from access.access_management_rules import (
    ADMIN_CAPABILITIES,
    grant_key,
    protect_final_administrators,
)
from access.access_management_services import confirm_access, preview_access
from access.audit import event as real_event
from access.context import OperationContext
from access.contracts import contract
from access.errors import AccessError
from access.models import (
    Area,
    Grant,
    Link,
    LoginSession,
    Master,
    Membership,
    Scope,
    SupervisorAssignment,
    User,
)
from access.tokens import issue_link


def area_access_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_area_access.AreaAccessTests",
            "tests.test_access_management.AccessManagementTests.test_options_are_scoped_templates_revisable_and_queries_constant",
            "tests.test_access_management.AccessManagementTests.test_move_is_blocked_for_other_scopes_multiple_memberships_and_responsibility",
            "tests.test_configuration_roles.ConfigurationRoleTests.test_supervisor_permission_changes_only_masters_and_assigned",
            "tests.test_configuration_roles.ConfigurationRoleTests.test_http_management_without_permission_read_has_no_grant_or_option_leak",
            "tests.test_configuration_roles.ConfigurationRoleTests.test_role_loss_closes_assignments_and_hash_includes_assignment_changes",
        ]
    )


@override_settings(ALLOWED_HOSTS=["testserver"])
class AreaAccessTests(TransactionTestCase):
    def setUp(self):
        self.scopes = [
            Scope.objects.create(name=f"area-access-{code}") for code in ("COM", "STC", "OTHER")
        ]
        self.areas = [
            Area.objects.create(scope=scope, code=code, name=code)
            for scope, code in zip(self.scopes, ("COM", "STC", "OTHER"))
        ]
        self.resources = [
            Master.objects.create(scope=scope, name=f"Synthetic {index}")
            for index, scope in enumerate(self.scopes)
        ]
        self.actor = self.person("actor", 0)
        self.target = self.person("target", 0)
        for index in (0, 1):
            Membership.objects.create(
                user=self.actor, area=self.areas[index], role="administrator", created_by=self.actor
            )
            Membership.objects.create(
                user=self.target, area=self.areas[index], role="operator", created_by=self.actor
            )
            for cap in settings.POLICY["capabilities"]:
                self.grant(self.actor, cap, index, True)
            self.grant(self.target, "masters.read", index)
        self.context = self.ctx(self.actor)
        self.client = self.session(self.actor)
        self.url = f"/api/v1/users/{self.target.pk}/access-management"

    def person(self, name, index):
        return User.objects.create_user(
            f"area-access-{name}@tfm.test",
            scope=self.scopes[index],
            display_name=f"Synthetic {name}",
            status="active",
        )

    def ctx(self, user):
        user.refresh_from_db()
        return OperationContext(user.pk, user.session_epoch, uuid4())

    def grant(self, user, cap, index, delegable=False):
        return Grant.objects.create(
            user=user,
            scope=self.scopes[index],
            capability=cap,
            resource=self.resources[index] if cap.startswith("masters.") else None,
            delegable=delegable,
            granted_by=self.actor,
            reason="Synthetic area access",
        )

    def session(self, user):
        client = Client(enforce_csrf_checks=True)
        client.force_login(user)
        LoginSession.objects.create(
            key=client.session.session_key, user=user, epoch=user.session_epoch
        )
        client.get("/api/v1/auth/csrf")
        return client

    def permission(self, cap="masters.read", index=1, delegable=False):
        return {
            "capability": cap,
            "resource_id": str(self.resources[index].pk) if cap.startswith("masters.") else None,
            "delegable": delegable,
        }

    def data(self, role="operator", permissions=None):
        self.target.refresh_from_db()
        return {
            "mode": "area_access",
            "area_id": str(self.areas[1].pk),
            "role": role,
            "permissions": [self.permission()] if permissions is None else permissions,
            "expected_revision": self.target.access_revision,
            "reason": "Synthetic selected-area edit",
        }

    def post(self, suffix, data, client=None):
        client = client or self.client
        return client.post(
            self.url + suffix,
            json.dumps(data),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies[settings.CSRF_COOKIE_NAME].value,
        )

    def validate(self, schema, body):
        doc = contract()
        Draft202012Validator(
            {"$ref": "#/components/schemas/" + schema, "components": doc["components"]},
            format_checker=FormatChecker(),
        ).validate(body)

    def other_area_rows(self):
        return (
            list(
                Membership.objects.filter(user=self.target)
                .exclude(area=self.areas[1])
                .order_by("pk")
                .values()
            ),
            list(
                Grant.objects.filter(user=self.target)
                .exclude(scope=self.scopes[1])
                .order_by("pk")
                .values()
            ),
        )

    def snapshot(self):
        return [
            list(model.objects.order_by("pk").values())
            for model in (User, Membership, Grant, SupervisorAssignment, LoginSession, Link)
        ]

    def test_secondary_http_admin_select_all_explicit_without_moving_or_touching_primary(self):
        from maestras.models import Maestra

        # This positive scenario edits an explicitly registered operational resource.
        Maestra.objects.create(
            resource=self.resources[1],
            scope_id=self.scopes[1].pk,
            kind="matriz_unica",
            synthetic=False,
        )
        before = self.other_area_rows()
        original_scope = self.target.scope_id
        response = self.client.get(self.url, {"area_id": str(self.areas[1].pk)})
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        self.validate("AccessManagement", body)
        self.assertEqual(body["access_area"]["id"], str(self.areas[1].pk))
        self.assertEqual(body["primary_area"]["id"], str(self.areas[0].pk))
        self.assertIn("update_area_access", body["available_actions"])
        self.assertEqual({row["scope_id"] for row in body["permissions"]}, {str(self.scopes[1].pk)})
        self.assertEqual({row["area"]["code"] for row in body["memberships"]}, {"COM", "STC"})
        self.assertEqual([row["area"]["code"] for row in body["manageable_areas"]], ["STC"])
        selected = body["manageable_areas"][0]["available_permissions"]
        data = self.data("administrator", selected)
        preview = self.post("/preview", data)
        self.assertEqual(preview.status_code, 200, preview.content)
        self.validate("AccessManagementPreview", preview.json())
        effects = preview.json()["effects"]
        self.assertEqual(effects["primary_area_before"], effects["primary_area_after"])
        self.assertEqual(effects["primary_area_after"]["code"], "COM")
        self.assertEqual(
            {row["area"]["code"]: row["role"] for row in effects["memberships_after"]},
            {"COM": "operator", "STC": "administrator"},
        )
        saved = self.post("/confirm", {**data, "plan_hash": preview.json()["plan_hash"]})
        self.assertEqual(saved.status_code, 200, saved.content)
        self.target.refresh_from_db()
        self.assertEqual(self.target.scope_id, original_scope)
        self.assertEqual(self.other_area_rows(), before)
        self.assertEqual(
            {
                grant_key(row)
                for row in Grant.objects.filter(
                    user=self.target, scope=self.scopes[1], revoked_at__isnull=True
                )
            },
            {
                (
                    row["capability"],
                    self.resources[1].pk if row["resource_id"] else None,
                    row["delegable"],
                )
                for row in selected
            },
        )
        historical = Membership.objects.get(user=self.target, area=self.areas[1], role="operator")
        self.assertIsNotNone(historical.ended_at)
        self.assertEqual(
            Membership.objects.get(
                user=self.target, area=self.areas[1], ended_at__isnull=True
            ).role,
            "administrator",
        )
        self.assertEqual(
            self.post("/confirm", {**data, "plan_hash": preview.json()["plan_hash"]}).status_code,
            409,
        )

    def test_role_only_cannot_activate_unchanged_dormant_grants_without_final_authority(self):
        Membership.objects.filter(user=self.target, area=self.areas[1]).update(role=None)
        dormant = self.grant(self.target, "audit.read", 1)
        current = [self.permission(), self.permission("audit.read")]
        Grant.objects.filter(user=self.actor, scope=self.scopes[1], capability="audit.read").update(
            delegable=False
        )
        before = self.snapshot()
        with self.assertRaises(AccessError) as denied:
            preview_access(self.context, self.target.pk, self.data("administrator", current))
        self.assertEqual(denied.exception.status, 403)
        self.assertEqual(self.snapshot(), before)
        Grant.objects.filter(user=self.actor, scope=self.scopes[1], capability="audit.read").update(
            delegable=True
        )
        data = self.data("administrator", current)
        plan = preview_access(self.context, self.target.pk, data)
        self.assertEqual((plan["add"], plan["remove"]), (set(), []))
        old_grants = list(Grant.objects.filter(user=self.target).order_by("pk").values())
        confirm_access(self.context, self.target.pk, {**data, "plan_hash": plan["hash"]})
        self.assertEqual(
            list(Grant.objects.filter(user=self.target).order_by("pk").values()), old_grants
        )
        dormant.refresh_from_db()
        self.assertIsNone(dormant.revoked_at)

    def test_selected_assignments_close_with_explicit_effects_and_foreign_assignments_untouched(
        self,
    ):
        Membership.objects.filter(user=self.target, area=self.areas[1]).update(role="supervisor")
        member = self.person("member", 1)
        other_member = self.person("foreign-member", 0)
        local = SupervisorAssignment.objects.create(
            area=self.areas[1], supervisor=self.target, member=member, assigned_by=self.actor
        )
        foreign = SupervisorAssignment.objects.create(
            area=self.areas[0], supervisor=self.target, member=other_member, assigned_by=self.actor
        )
        foreign_before = SupervisorAssignment.objects.values().get(pk=foreign.pk)
        self.session(member)
        self.session(self.target)
        issue_link(self.target, "reset")
        issue_link(member, "reset")
        data = self.data("operator")
        preview = self.post("/preview", data)
        self.assertEqual(preview.status_code, 200, preview.content)
        self.assertEqual(
            [row["id"] for row in preview.json()["effects"]["assignments_to_end"]], [str(local.pk)]
        )
        saved = self.post("/confirm", {**data, "plan_hash": preview.json()["plan_hash"]})
        self.assertEqual(saved.status_code, 200, saved.content)
        local.refresh_from_db()
        self.assertIsNotNone(local.ended_at)
        self.assertEqual(SupervisorAssignment.objects.values().get(pk=foreign.pk), foreign_before)
        self.assertFalse(
            LoginSession.objects.filter(
                user__in=[member, self.target], revoked_at__isnull=True
            ).exists()
        )
        self.assertFalse(
            Link.objects.filter(user__in=[member, self.target], consumed_at__isnull=True).exists()
        )
        other_member.refresh_from_db()
        self.assertEqual(other_member.session_epoch, 0)

    def test_cross_area_member_promotion_rejected_and_relationship_changes_invalidate_hash(self):
        supervisor = self.person("foreign-supervisor", 0)
        foreign = SupervisorAssignment.objects.create(
            area=self.areas[0], supervisor=supervisor, member=self.target, assigned_by=self.actor
        )
        before = self.snapshot()
        for role in ("supervisor", "administrator"):
            response = self.post("/preview", self.data(role))
            self.assertEqual(response.status_code, 409, response.content)
            self.assertEqual(response.json()["code"], "area_assignment_conflict")
            self.assertNotIn(str(foreign.pk), response.json()["message"])
            self.assertEqual(self.snapshot(), before)
        data = self.data("viewer")
        plan = preview_access(self.context, self.target.pk, data)
        SupervisorAssignment.objects.filter(pk=foreign.pk).update(
            ended_at=clock.now(), ended_by=self.actor
        )
        before = self.snapshot()
        with self.assertRaises(AccessError) as stale:
            confirm_access(self.context, self.target.pk, {**data, "plan_hash": plan["hash"]})
        self.assertEqual(stale.exception.status, 409)
        self.assertEqual(self.snapshot(), before)

    def test_cas_hash_authority_and_late_error_rollback(self):
        from maestras.models import Maestra

        Maestra.objects.create(
            resource=self.resources[1],
            scope_id=self.scopes[1].pk,
            kind="matriz_unica",
            synthetic=False,
        )
        data = self.data("viewer", [self.permission(), self.permission("masters.edit")])
        plan = preview_access(self.context, self.target.pk, data)
        before = self.snapshot()
        with self.assertRaises(AccessError):
            confirm_access(
                self.context,
                self.target.pk,
                {**data, "role": "administrator", "plan_hash": plan["hash"]},
            )
        self.assertEqual(self.snapshot(), before)
        Grant.objects.filter(
            user=self.actor, scope=self.scopes[1], capability="masters.edit"
        ).update(delegable=False)
        before = self.snapshot()
        with self.assertRaises(AccessError) as lost:
            confirm_access(self.context, self.target.pk, {**data, "plan_hash": plan["hash"]})
        self.assertEqual(lost.exception.status, 403)
        self.assertEqual(self.snapshot(), before)
        Grant.objects.filter(
            user=self.actor, scope=self.scopes[1], capability="masters.edit"
        ).update(delegable=True)
        plan = preview_access(self.context, self.target.pk, data)
        before = self.snapshot()

        def late_failure(*args, **kwargs):
            real_event(*args, **kwargs)
            if args[1] == "account.access.change":
                raise RuntimeError("Synthetic late audit failure")

        with (
            patch("access.access_management_services.event", side_effect=late_failure),
            self.assertRaises(RuntimeError),
        ):
            confirm_access(self.context, self.target.pk, {**data, "plan_hash": plan["hash"]})
        self.assertEqual(self.snapshot(), before)
        User.objects.filter(pk=self.target.pk).update(
            access_revision=self.target.access_revision + 1
        )
        with self.assertRaises(AccessError) as revision:
            confirm_access(self.context, self.target.pk, {**data, "plan_hash": plan["hash"]})
        self.assertEqual(revision.exception.status, 409)

    def test_last_administrator_guard_uses_selected_scope_and_does_not_demote_primary(self):
        for index in (0, 1):
            Membership.objects.filter(user=self.target, area=self.areas[index]).update(
                role="administrator"
            )
            for cap in ADMIN_CAPABILITIES:
                self.grant(self.target, cap, index, True)
        Membership.objects.filter(user=self.actor, area=self.areas[0]).update(role="operator")
        previous = list(Grant.objects.filter(user=self.target, revoked_at__isnull=True))
        protect_final_administrators(
            self.target,
            previous,
            [],
            set(),
            self.scopes[1].pk,
            final_role="viewer",
            organization_change=True,
            role_scope_id=self.scopes[1].pk,
        )
        Membership.objects.filter(user=self.actor, area=self.areas[1]).update(role="operator")
        with self.assertRaises(AccessError) as last:
            protect_final_administrators(
                self.target,
                previous,
                [],
                set(),
                self.scopes[1].pk,
                final_role="viewer",
                organization_change=True,
                role_scope_id=self.scopes[1].pk,
            )
        self.assertEqual((last.exception.code, last.exception.status), ("last_administrator", 409))

    def test_self_supervisor_outsider_unowned_or_nonmember_area_and_invalid_queries_denied(self):
        with self.assertRaises(AccessError) as self_edit:
            preview_access(self.context, self.actor.pk, self.data())
        self.assertEqual(self_edit.exception.status, 403)
        outsider = self.person("outsider", 2)
        Membership.objects.create(
            user=outsider, area=self.areas[1], role="operator", created_by=self.actor
        )
        with self.assertRaises(AccessError) as hidden:
            preview_access(self.context, outsider.pk, self.data())
        self.assertEqual(hidden.exception.status, 404)
        supervisor = self.person("team-supervisor", 0)
        Membership.objects.create(
            user=supervisor, area=self.areas[0], role="supervisor", created_by=self.actor
        )
        for cap in settings.POLICY["capabilities"]:
            self.grant(supervisor, cap, 0, True)
        SupervisorAssignment.objects.create(
            area=self.areas[0], supervisor=supervisor, member=self.target, assigned_by=self.actor
        )
        sup_data = {
            **self.data("administrator"),
            "area_id": str(self.areas[0].pk),
            "permissions": [self.permission(index=0)],
        }
        with self.assertRaises(AccessError) as sup:
            preview_access(self.ctx(supervisor), self.target.pk, sup_data)
        self.assertEqual(sup.exception.status, 403)
        legacy = {
            "mode": "permissions",
            "expected_revision": self.target.access_revision,
            "permissions": [self.permission(index=0)],
        }
        preview_access(self.ctx(supervisor), self.target.pk, legacy)
        for query, expected in (
            ("?area_id=invalid", 400),
            ("?extra=1", 400),
            (f"?area_id={self.areas[1].pk}&area_id={self.areas[1].pk}", 400),
            (f"?area_id={self.areas[2].pk}", 404),
        ):
            self.assertEqual(self.client.get(self.url + query).status_code, expected)
        bad = {**self.data(), "area_id": str(self.areas[2].pk)}
        with self.assertRaises(AccessError):
            preview_access(self.context, self.target.pk, bad)
        Grant.objects.filter(
            user=self.actor, scope=self.scopes[1], capability="accounts.read"
        ).update(revoked_at=clock.now())
        self.assertEqual(
            self.client.get(self.url, {"area_id": str(self.areas[1].pk)}).status_code, 404
        )

    def test_concurrent_confirmations_have_one_winner_and_preserve_other_area(self):
        before = self.other_area_rows()
        data = self.data("viewer")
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
            outcomes = list(pool.map(lambda _: run(), range(2)))
        self.assertEqual(sorted(outcomes), [200, 409])
        self.assertEqual(self.other_area_rows(), before)
        self.target.refresh_from_db()
        self.assertEqual(
            (self.target.scope_id, self.target.access_revision), (self.scopes[0].pk, 1)
        )
        self.assertEqual(
            Membership.objects.filter(
                user=self.target, area=self.areas[1], ended_at__isnull=True
            ).count(),
            1,
        )
