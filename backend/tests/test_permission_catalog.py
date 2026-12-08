"""Operational catalogs exclude fixtures while preserving historical access exactly."""

import json
from unittest.mock import patch
from uuid import uuid4

from django.conf import settings
from django.test import Client, TransactionTestCase, override_settings
from jsonschema import Draft202012Validator, FormatChecker

from access import account_services
from access.access_management_services import confirm_access, preview_access
from access.context import OperationContext
from access.contracts import contract
from access.errors import AccessError
from access.mail import deliver
from access.models import (
    Area,
    AuditEvent,
    Grant,
    Link,
    LoginSession,
    MailDelivery,
    Master,
    Membership,
    Scope,
    User,
)
from access.tokens import issue_link
from maestras.models import Maestra
from maestras.public import operational_permission_resources
from notifications.models import Notification


def operative_catalog_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_permission_catalog.PermissionCatalogTests",
            "tests.test_area_access.AreaAccessTests.test_secondary_http_admin_select_all_explicit_without_moving_or_touching_primary",
            "tests.test_area_access.AreaAccessTests.test_role_only_cannot_activate_unchanged_dormant_grants_without_final_authority",
            "tests.test_invitation_assignments.InvitationAssignmentTests.test_four_roles_and_revised_explicit_grants_only_single_invitation",
            "tests.test_invitation_areas.InvitationAreaTests.test_single_area_and_both_legacy_forms",
        ]
    )


def updated_operational_fixture_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_area_access.AreaAccessTests.test_cas_hash_authority_and_late_error_rollback",
            "tests.test_invitation_assignments.InvitationAssignmentTests.test_options_contract_scoped_resource_visibility_shared_templates_and_read_only",
        ]
    )


@override_settings(ALLOWED_HOSTS=["testserver"], ACCESS_MAIL_MODE="capture")
class PermissionCatalogTests(TransactionTestCase):
    def setUp(self):
        self.scopes = [Scope.objects.create(name=f"technical-scope-{index}") for index in range(3)]
        self.areas = [
            Area.objects.create(scope=scope, code=code, name=code)
            for scope, code in zip(self.scopes, ("COM", "STC", "OTHER"))
        ]
        self.actor = User.objects.create_user(
            "catalog-actor@tfm.test",
            scope=self.scopes[0],
            display_name="Admin sintético",
            status="active",
        )
        self.target = User.objects.create_user(
            "catalog-target@tfm.test",
            scope=self.scopes[0],
            display_name="Usuario sintético",
            status="active",
        )
        for area in self.areas[:2]:
            Membership.objects.create(
                user=self.actor, area=area, role="administrator", created_by=self.actor
            )
            Membership.objects.create(
                user=self.target, area=area, role="operator", created_by=self.actor
            )
            for cap in settings.POLICY["capabilities"]:
                if not cap.startswith("masters."):
                    self.grant(self.actor, cap, area.scope_id, None, True)
        self.operational = [
            self.resource("Matriz operativa de prueba", 0),
            self.resource("Backs operativa de prueba", 0),
        ]
        for resource, kind in zip(self.operational, ("matriz_unica", "backs_agrupados")):
            Maestra.objects.create(
                resource=resource, scope_id=resource.scope_id, kind=kind, synthetic=False
            )
        self.fixture = self.resource("Maestra sintética ámbito-b", 0)
        self.synthetic = self.resource("Registro de prueba sintético", 0)
        Maestra.objects.create(
            resource=self.synthetic, scope_id=self.scopes[0].pk, kind="matriz_unica", synthetic=True
        )
        self.stc_fixture = self.resource("Recurso técnico STC", 1)
        self.incoherent = self.resource("Registro incoherente", 0)
        Maestra.objects.create(
            resource=self.incoherent,
            scope_id=self.scopes[1].pk,
            kind="backs_agrupados",
            synthetic=False,
        )
        self.foreign = self.resource("Maestra ajena", 2)
        Maestra.objects.create(
            resource=self.foreign, scope_id=self.scopes[2].pk, kind="matriz_unica", synthetic=False
        )
        for resource in [
            *self.operational,
            self.fixture,
            self.synthetic,
            self.stc_fixture,
            self.incoherent,
        ]:
            for cap in ("masters.read", "masters.edit", "masters.export"):
                self.grant(self.actor, cap, resource.scope_id, resource, True)
        self.old = self.grant(self.target, "masters.read", self.scopes[0].pk, self.fixture)
        self.current = self.grant(
            self.target, "masters.read", self.scopes[0].pk, self.operational[0]
        )
        self.secondary = self.grant(
            self.target, "masters.read", self.scopes[1].pk, self.stc_fixture
        )
        self.context = OperationContext(self.actor.pk, self.actor.session_epoch, uuid4())
        self.client = Client(enforce_csrf_checks=True)
        self.client.force_login(self.actor)
        LoginSession.objects.create(
            key=self.client.session.session_key, user=self.actor, epoch=self.actor.session_epoch
        )
        self.client.get("/api/v1/auth/csrf")
        self.url = f"/api/v1/users/{self.target.pk}/access-management"
        limiter = patch("access.api.limit")
        limiter.start()
        self.addCleanup(limiter.stop)

    def resource(self, name, index):
        return Master.objects.create(scope=self.scopes[index], name=name)

    def grant(self, user, cap, scope_id, resource, delegable=False):
        return Grant.objects.create(
            user=user,
            capability=cap,
            scope_id=scope_id,
            resource=resource,
            delegable=delegable,
            granted_by=self.actor,
            reason="Synthetic catalog history",
        )

    def permission(self, resource, cap="masters.read", delegable=False):
        return {"capability": cap, "resource_id": str(resource.pk), "delegable": delegable}

    def data(self, **extra):
        self.target.refresh_from_db()
        return {
            "mode": "area_access",
            "area_id": str(self.areas[0].pk),
            "role": "operator",
            "expected_revision": self.target.access_revision,
            "permissions": [self.permission(self.fixture), self.permission(self.operational[0])],
            **extra,
        }

    def snapshot(self):
        return [
            list(model.objects.order_by("pk").values())
            for model in (
                User,
                Grant,
                Membership,
                Master,
                Maestra,
                Link,
                MailDelivery,
                Notification,
            )
        ]

    def validate(self, schema, value):
        doc = contract()
        Draft202012Validator(
            {"$ref": "#/components/schemas/" + schema, "components": doc["components"]},
            format_checker=FormatChecker(),
        ).validate(value)

    def test_public_catalog_options_only_registered_operational_coherent_and_authorized(self):
        public = operational_permission_resources([self.scopes[0].pk, self.scopes[1].pk])
        self.assertEqual(
            {row["id"] for row in public}, {resource.pk for resource in self.operational}
        )
        before = self.snapshot()
        options = self.client.get("/api/v1/users/invitation-options")
        self.assertEqual(options.status_code, 200, options.content)
        self.validate("UserInvitationOptions", options.json())
        areas = {row["area"]["code"]: row for row in options.json()["areas"]}
        self.assertEqual(
            {row["id"] for row in areas["COM"]["resources"]},
            {str(resource.pk) for resource in self.operational},
        )
        self.assertEqual(areas["STC"]["resources"], [])
        self.assertFalse(
            any(row["resource_id"] is not None for row in areas["STC"]["available_permissions"])
        )
        self.assertNotIn(self.fixture.name, json.dumps(options.json(), ensure_ascii=False))
        self.assertNotIn(str(self.foreign.pk), json.dumps(options.json()))
        editor = self.client.get(self.url, {"area_id": str(self.areas[0].pk)})
        self.assertEqual(editor.status_code, 200, editor.content)
        body = editor.json()
        self.validate("AccessManagement", body)
        self.assertEqual(body["preserved_permission_ids"], [str(self.old.pk)])
        self.assertEqual(
            {row["id"] for row in body["permissions"]}, {str(self.old.pk), str(self.current.pk)}
        )
        self.assertNotIn(self.fixture.name, json.dumps(body, ensure_ascii=False))
        secondary = self.client.get(self.url, {"area_id": str(self.areas[1].pk)}).json()
        self.assertEqual(secondary["preserved_permission_ids"], [str(self.secondary.pk)])
        self.assertEqual(secondary["manageable_areas"][0]["resources"], [])
        self.assertEqual(self.snapshot(), before)
        Grant.objects.filter(
            user=self.actor, scope=self.scopes[0], capability="capabilities.read"
        ).delete()
        hidden = self.client.get(self.url, {"area_id": str(self.areas[0].pk)}).json()
        self.assertEqual((hidden["permissions"], hidden["preserved_permission_ids"]), ([], []))

    def test_invitation_operational_positive_and_technical_or_unregistered_negative(self):
        base = {
            "email": "catalog-invite@tfm.test",
            "first_name": "Nombre",
            "last_name": "Invitado",
            "area_assignments": [
                {
                    "area_id": str(self.areas[0].pk),
                    "role": "operator",
                    "permissions": [self.permission(self.operational[0])],
                },
                {"area_id": str(self.areas[1].pk), "role": "viewer", "permissions": []},
            ],
        }
        for resource in (self.fixture, self.synthetic, self.incoherent):
            data = {
                **base,
                "area_assignments": [
                    {
                        "area_id": str(self.areas[0].pk),
                        "role": "operator",
                        "permissions": [self.permission(resource)],
                    }
                ],
            }
            before = self.snapshot()
            with self.assertRaises(AccessError) as denied:
                account_services.create_account(self.context, **data, delivery=deliver)
            self.assertEqual(
                (denied.exception.code, denied.exception.status),
                ("permission_catalog_changed", 409),
            )
            self.assertEqual(self.snapshot(), before)
        account = account_services.create_account(self.context, **base, delivery=deliver)
        self.assertEqual(Grant.objects.filter(user=account).count(), 1)
        self.assertEqual(Link.objects.filter(user=account).count(), 1)
        self.assertEqual(MailDelivery.objects.filter(user=account).count(), 1)
        self.assertEqual(
            Notification.objects.filter(
                owner=self.actor,
                event_id__in=AuditEvent.objects.filter(account=account).values("id"),
            ).count(),
            1,
        )

    def test_existing_preserved_exact_and_operational_changes_do_not_touch_history(self):
        before_old = Grant.objects.values().get(pk=self.old.pk)
        before_secondary = Grant.objects.values().get(pk=self.secondary.pk)
        issue_link(self.target, "reset")
        data = self.data(
            role="administrator",
            permissions=[
                self.permission(self.fixture),
                self.permission(self.operational[0]),
                self.permission(self.operational[1], "masters.edit"),
            ],
        )
        plan = preview_access(self.context, self.target.pk, data)
        self.assertEqual(plan["remove"], [])
        self.assertEqual({key[1] for key in plan["add"]}, {self.operational[1].pk})
        confirm_access(self.context, self.target.pk, {**data, "plan_hash": plan["hash"]})
        self.assertEqual(Grant.objects.values().get(pk=self.old.pk), before_old)
        self.assertEqual(Grant.objects.values().get(pk=self.secondary.pk), before_secondary)
        self.target.refresh_from_db()
        self.assertEqual(self.target.scope_id, self.scopes[0].pk)

    def test_omission_modification_new_outside_and_dormant_authority_are_rejected(self):
        for permissions in (
            [self.permission(self.operational[0])],
            [self.permission(self.fixture, delegable=True), self.permission(self.operational[0])],
            [
                self.permission(self.fixture),
                self.permission(self.operational[0]),
                self.permission(self.fixture, "masters.edit"),
            ],
        ):
            before = self.snapshot()
            with self.assertRaises(AccessError) as denied:
                preview_access(self.context, self.target.pk, self.data(permissions=permissions))
            self.assertEqual(
                (denied.exception.code, denied.exception.status),
                ("permission_catalog_changed", 409),
            )
            self.assertEqual(self.snapshot(), before)
        latent = self.grant(self.target, "audit.read", self.scopes[0].pk, None)
        data = self.data(
            role="administrator",
            permissions=[
                *self.data()["permissions"],
                {"capability": "audit.read", "resource_id": None, "delegable": False},
            ],
        )
        Grant.objects.filter(user=self.actor, scope=self.scopes[0], capability="audit.read").update(
            delegable=False
        )
        before = self.snapshot()
        with self.assertRaises(AccessError) as dormant:
            preview_access(self.context, self.target.pk, data)
        self.assertEqual(dormant.exception.status, 403)
        self.assertEqual(self.snapshot(), before)
        self.assertIsNone(latent.revoked_at)

    def test_nonmoving_legacy_preserves_exact_but_real_transfer_keeps_explicit_retirements(self):
        for mode in ("permissions", "organization"):
            data = self.data(mode=mode)
            if mode == "permissions":
                data.pop("area_id")
                data.pop("role")
            bad = {**data, "permissions": [self.permission(self.operational[0])]}
            before = self.snapshot()
            with self.assertRaises(AccessError) as omitted:
                preview_access(self.context, self.target.pk, bad)
            self.assertEqual(omitted.exception.code, "permission_catalog_changed")
            self.assertEqual(self.snapshot(), before)
            plan = preview_access(self.context, self.target.pk, data)
            confirm_access(self.context, self.target.pk, {**data, "plan_hash": plan["hash"]})
            self.old.refresh_from_db()
            self.assertIsNone(self.old.revoked_at)
        moving = User.objects.create_user(
            "catalog-move@tfm.test",
            scope=self.scopes[0],
            status="active",
            display_name="Move synthetic",
        )
        Membership.objects.create(
            user=moving, area=self.areas[0], role="operator", created_by=self.actor
        )
        old = self.grant(moving, "masters.read", self.scopes[0].pk, self.fixture)
        data = {
            "mode": "organization",
            "area_id": str(self.areas[1].pk),
            "role": "operator",
            "expected_revision": moving.access_revision,
            "permissions": [self.permission(self.stc_fixture)],
        }
        plan = preview_access(self.context, moving.pk, data)
        self.assertTrue(plan["moving"])
        self.assertEqual([row.pk for row in plan["remove"]], [old.pk])
        confirm_access(self.context, moving.pk, {**data, "plan_hash": plan["hash"]})
        old.refresh_from_db()
        moving.refresh_from_db()
        self.assertIsNotNone(old.revoked_at)
        self.assertEqual(moving.scope_id, self.scopes[1].pk)

    def test_catalog_classification_invalidates_hash_but_name_only_does_not_add_rights(self):
        data = self.data()
        plan = preview_access(self.context, self.target.pk, data)
        Master.objects.filter(pk=self.operational[0].pk).update(name="Nombre operativo actualizado")
        renamed = preview_access(self.context, self.target.pk, data)
        self.assertEqual(renamed["hash"], plan["hash"])
        Maestra.objects.filter(pk=self.operational[0].pk).update(
            synthetic=True, kind="backs_agrupados"
        )
        before = self.snapshot()
        with self.assertRaises(AccessError) as changed:
            confirm_access(self.context, self.target.pk, {**data, "plan_hash": plan["hash"]})
        self.assertEqual((changed.exception.code, changed.exception.status), ("conflict", 409))
        self.assertEqual(self.snapshot(), before)
