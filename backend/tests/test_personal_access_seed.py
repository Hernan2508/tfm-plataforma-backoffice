"""Local Personal grants are scoped, auditable and safe to replay."""

from unittest.mock import patch

from django.db import transaction
from django.test import TestCase

from access import clock
from access.authorization import ADMIN_CAPABILITIES
from access.errors import AccessError
from access.models import Area, AuditEvent, Grant, Master, Membership, Scope, User
from access.resource_services import (
    PERSONAL_CAPABILITIES,
    plan_local_personal_access,
    provision_local_personal_access,
)


class PersonalAccessSeedTests(TestCase):
    def setUp(self):
        self.scope = Scope.objects.create(name="Prueba de Personal")
        self.area = Area.objects.create(code="TST", name="Área sintética", scope=self.scope)
        self.actor = User.objects.create_user(
            "personal-admin@tfm.test", scope=self.scope, status="active"
        )
        self.member = User.objects.create_user(
            "personal-member@tfm.test", scope=self.scope, status="active"
        )
        self.membership = Membership.objects.create(
            user=self.actor, area=self.area, role="administrator", created_by=self.actor
        )
        self.matrix = Master.objects.create(scope=self.scope, name="Matriz Única sintética")
        self.personal = Master.objects.create(scope=self.scope, name="Maestra Personal")
        for cap in ADMIN_CAPABILITIES:
            self.grant(self.actor, cap, delegable=True)
        for cap in PERSONAL_CAPABILITIES:
            self.grant(
                self.actor,
                cap,
                resource=self.matrix,
                delegable=cap != "masters.delegate",
            )

    def grant(self, user, capability, *, resource=None, delegable=False):
        return Grant.objects.create(
            user=user,
            scope=self.scope,
            capability=capability,
            resource=resource,
            delegable=delegable,
            granted_by=self.actor,
            reason="Concesión de prueba sintética",
        )

    def plan(self):
        return plan_local_personal_access(self.scope.pk, self.actor.pk, self.matrix.pk)

    def provision(self, approved, *, created=True):
        with transaction.atomic():
            return provision_local_personal_access(
                self.scope.pk,
                self.actor.pk,
                self.matrix.pk,
                self.personal.pk,
                expected_plan_hash=approved,
                catalog_created=created,
            )

    def test_mirrors_exact_resource_permissions_once_and_audits_every_grant(self):
        plan = self.plan()
        self.assertEqual(self.provision(plan["plan_hash"]), 7)
        applied = Grant.objects.filter(resource=self.personal)
        self.assertEqual(set(applied.values_list("user_id", flat=True)), {self.actor.pk})
        self.assertEqual(
            list(applied.order_by("capability").values("capability", "delegable")),
            plan["grants"],
        )
        self.assertEqual(
            AuditEvent.objects.filter(action="capability.grant", actor=self.actor).count(),
            7,
        )
        self.actor.refresh_from_db()
        self.assertEqual((self.actor.access_revision, self.actor.session_epoch), (1, 1))
        self.assertEqual(self.provision(plan["plan_hash"], created=False), 0)
        self.actor.refresh_from_db()
        self.assertEqual((self.actor.access_revision, self.actor.session_epoch), (1, 1))
        self.assertEqual(
            AuditEvent.objects.filter(action="capability.grant", actor=self.actor).count(),
            7,
        )

    def test_rejects_wildcard_permissions_or_missing_current_admin_role(self):
        wildcard = self.grant(self.member, "masters.read")
        with self.assertRaises(AccessError):
            self.plan()
        wildcard.delete()
        self.membership.role = "viewer"
        self.membership.save(update_fields=["role"])
        with self.assertRaises(AccessError):
            self.plan()
        self.assertFalse(Grant.objects.filter(resource=self.personal).exists())

    def test_rejects_stale_plan_and_never_revives_a_revoked_grant(self):
        plan = self.plan()
        Grant.objects.filter(resource=self.matrix, capability="masters.export").update(
            delegable=False
        )
        with self.assertRaises(AccessError):
            self.provision(plan["plan_hash"])
        self.assertFalse(Grant.objects.filter(resource=self.personal).exists())
        plan = self.plan()
        self.assertEqual(self.provision(plan["plan_hash"]), 7)
        revoked = Grant.objects.get(resource=self.personal, capability="masters.export")
        revoked.revoked_at = clock.now()
        revoked.save(update_fields=["revoked_at"])
        with self.assertRaises(AccessError):
            self.provision(plan["plan_hash"], created=False)
        self.assertEqual(Grant.objects.filter(resource=self.personal).count(), 7)
        self.assertEqual(
            Grant.objects.filter(resource=self.personal, revoked_at__isnull=True).count(),
            6,
        )

    def test_audit_failure_rolls_back_all_grants_and_access_revision(self):
        with (
            patch(
                "access.resource_services.event",
                side_effect=RuntimeError("audit failed"),
            ),
            self.assertRaises(RuntimeError),
        ):
            self.provision(self.plan()["plan_hash"])
        self.assertFalse(Grant.objects.filter(resource=self.personal).exists())
        self.actor.refresh_from_db()
        self.assertEqual((self.actor.access_revision, self.actor.session_epoch), (0, 0))
