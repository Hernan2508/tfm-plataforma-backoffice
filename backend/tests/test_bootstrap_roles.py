"""Fresh local bootstrap authority, preservation on repeat and atomic conflict rollback."""

import secrets
from io import StringIO
from unittest.mock import patch

from django.conf import settings
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TransactionTestCase, override_settings

from access import clock
from access.authorization import effective_administrators, grants
from access.models import Area, AuditEvent, Grant, Master, Membership, Scope, User


@override_settings(PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"])
class BootstrapRoleTests(TransactionTestCase):
    email = "bootstrap-roles-new@tfm.test"

    def bootstrap(self, **options):
        # Ephemeral synthetic credential, never emitted by the command or test.
        password = f"Aa1!{secrets.token_urlsafe(32)}"
        with patch.dict("os.environ", {"TFM_BOOTSTRAP_PASSWORD": password}):
            call_command("bootstrap_local", email=self.email, stdout=StringIO(), **options)
        return User.objects.get(email=self.email)

    def snapshot(self):
        return [
            list(model.objects.order_by("pk").values())
            for model in (Scope, Area, User, Membership, Master, Grant, AuditEvent)
        ]

    def test_fresh_bootstrap_has_two_effective_admin_memberships_and_audit(self):
        user = self.bootstrap(scenarios=True)
        areas = list(Area.objects.order_by("code"))
        self.assertEqual([area.code for area in areas], ["COM", "STC"])
        self.assertEqual({area.scope.name for area in areas}, set(settings.POLICY["scopes"]))
        members = list(Membership.objects.filter(user=user, ended_at__isnull=True))
        self.assertEqual(len(members), 2)
        self.assertTrue(all(member.role == "administrator" for member in members))
        for area in areas:
            self.assertEqual(
                effective_administrators(grants(user).filter(scope=area.scope)), {user.pk}
            )
        audit = list(AuditEvent.objects.filter(account=user, action="bootstrap.local"))
        self.assertEqual(len(audit), 2)
        self.assertEqual(
            {row.details["membership_id"] for row in audit}, {str(member.pk) for member in members}
        )
        self.assertTrue(all(row.details["role"] == "administrator" for row in audit))
        self.assertFalse(Membership.objects.exclude(user=user).exists())
        self.assertFalse(User.objects.exclude(pk=user.pk).filter(status="active").exists())

    def test_repeat_preserves_account_roles_grants_and_audit_even_after_changes(self):
        user = self.bootstrap()
        before = self.snapshot()
        self.bootstrap()
        self.assertEqual(self.snapshot(), before)
        Membership.objects.filter(user=user).update(role="operator")
        Grant.objects.filter(user=user, capability="accounts.read").update(
            revoked_at=clock.now(), revoked_by=user
        )
        User.objects.filter(pk=user.pk).update(status="inactive")
        before = self.snapshot()
        self.bootstrap()
        self.assertEqual(self.snapshot(), before)

    def test_existing_account_without_memberships_is_never_promoted(self):
        scope = Scope.objects.create(name=settings.POLICY["scopes"][0])
        user = User.objects.create_user(
            self.email, scope=scope, display_name="Existing synthetic", status="pending"
        )
        before = User.objects.values().get(pk=user.pk)
        self.bootstrap()
        self.assertEqual(User.objects.values().get(pk=user.pk), before)
        self.assertFalse(Membership.objects.exists())
        self.assertFalse(Area.objects.exists())
        self.assertFalse(Grant.objects.exists())
        self.assertFalse(AuditEvent.objects.exists())

    def test_incompatible_area_link_rolls_back_all_bootstrap_writes(self):
        other = Scope.objects.create(name="Synthetic conflicting scope")
        Area.objects.create(scope=other, code="COM", name="COM")
        before = self.snapshot()
        with self.assertRaises(CommandError):
            self.bootstrap()
        self.assertEqual(self.snapshot(), before)

    def test_valid_initial_links_reused_and_failed_audit_rolls_back(self):
        scopes = [Scope.objects.create(name=name) for name in settings.POLICY["scopes"]]
        areas = [
            Area.objects.create(scope=scope, code=code, name=code)
            for code, scope in zip(("COM", "STC"), scopes, strict=True)
        ]
        before = self.snapshot()
        with patch(
            "access.management.commands.bootstrap_local.AuditEvent.objects.create",
            side_effect=RuntimeError("Synthetic audit failure"),
        ):
            with self.assertRaises(RuntimeError):
                self.bootstrap()
        self.assertEqual(self.snapshot(), before)
        user = self.bootstrap()
        self.assertEqual(
            set(Membership.objects.filter(user=user).values_list("area_id", flat=True)),
            {area.pk for area in areas},
        )
