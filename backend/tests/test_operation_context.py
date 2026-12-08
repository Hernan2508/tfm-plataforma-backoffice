"""Real PostgreSQL use cases invoked without HttpRequest or a web session."""

import io
from unittest.mock import patch
from uuid import uuid4

from django.conf import settings
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TransactionTestCase

from access import account_services, capability_services, queries
from access.context import AuditContext, OperationContext, resolve_actor
from access.errors import AccessError
from access.mail import deliver
from access.models import Area, AuditEvent, Grant, Link, MailDelivery, Membership, Scope, User


class OperationContextTests(TransactionTestCase):
    def setUp(self):
        self.scope = Scope.objects.create(name="context-synthetic")
        self.other_scope = Scope.objects.create(name="other-synthetic")
        self.actor = User.objects.create_user(
            "context-admin@tfm.test",
            display_name="Actor sintético",
            scope=self.scope,
            status="active",
        )
        self.target = User.objects.create_user(
            "context-target@tfm.test",
            display_name="Destino sintético",
            scope=self.scope,
            status="active",
        )
        for capability in settings.POLICY["capabilities"]:
            if not capability.startswith("masters."):
                Grant.objects.create(
                    user=self.actor,
                    scope=self.scope,
                    capability=capability,
                    delegable=True,
                    granted_by=self.actor,
                    reason="Prueba sintética",
                )
        area = Area.objects.create(
            scope=self.scope, code="SYN", name="Synthetic authorization area"
        )
        Membership.objects.create(
            user=self.actor, area=area, role="administrator", created_by=self.actor
        )
        self.context = OperationContext(self.actor.pk, self.actor.session_epoch, uuid4())

    def create(self, context=None, **changes):
        data = dict(
            email="new-context@tfm.test",
            display_name="Nueva sintética",
            scope_id=self.scope.pk,
            delivery=deliver,
        )
        data.update(changes)
        return account_services.create_account(self.context if context is None else context, **data)

    def grant(self, **changes):
        data = dict(
            user_id=self.target.pk,
            scope_id=self.scope.pk,
            resource_id=None,
            capability="accounts.read",
            delegable=False,
            reason="Prueba directa",
        )
        data.update(changes)
        return capability_services.grant_capability(self.context, **data)

    def test_create_without_http_has_atomic_link_mail_and_correlated_audit(self):
        account = self.create(email=" NEW-CONTEXT@TFM.TEST ", display_name=" Nombre ")
        self.assertEqual(account.email, "new-context@tfm.test")
        self.assertEqual(account.display_name, "Nombre")
        self.assertEqual(account.status, "pending")
        self.assertFalse(account.has_usable_password())
        self.assertFalse(Grant.objects.filter(user=account).exists())
        self.assertEqual(Link.objects.filter(user=account).count(), 1)
        self.assertEqual(
            MailDelivery.objects.get(user=account).correlation_id, self.context.correlation_id
        )
        event = AuditEvent.objects.get(action="account.create", account=account)
        self.assertEqual(
            (event.actor_id, event.correlation_id), (self.actor.pk, self.context.correlation_id)
        )

    def test_denial_without_http_is_audited_once_and_creates_no_business_data(self):
        context = OperationContext(self.target.pk, self.target.session_epoch, uuid4())
        with self.assertRaises(AccessError) as rejected:
            self.create(context)
        self.assertEqual(rejected.exception.code, "permission_denied")
        self.assertTrue(rejected.exception.audit_recorded)
        self.assertFalse(User.objects.filter(email="new-context@tfm.test").exists())
        self.assertFalse(Link.objects.exists())
        self.assertFalse(MailDelivery.objects.exists())
        event = AuditEvent.objects.get(correlation_id=context.correlation_id)
        self.assertEqual((event.actor_id, event.outcome), (self.target.pk, "permission_denied"))

    def test_context_cannot_omit_or_replace_actor_epoch(self):
        for context in (
            AuditContext(uuid4()),
            object(),
            OperationContext(uuid4(), 0, uuid4()),
            OperationContext(self.actor.pk, self.actor.session_epoch + 1, uuid4()),
        ):
            with self.subTest(context=type(context).__name__), self.assertRaises(AccessError):
                self.create(context)
        with self.assertRaises(AccessError):
            account_services.create_account(
                None,
                email="absent@tfm.test",
                display_name="Nombre",
                scope_id=self.scope.pk,
                delivery=deliver,
            )
        for epoch in (None, True, -1, "0"):
            with self.subTest(epoch=epoch), self.assertRaises(AccessError):
                OperationContext(self.actor.pk, epoch, uuid4())
        self.actor.status = "inactive"
        self.actor.save(update_fields=["status"])
        with self.assertRaises(AccessError):
            queries.list_accounts(self.context)
        self.assertFalse(Link.objects.exists())
        self.assertFalse(MailDelivery.objects.exists())

    def test_domain_input_validation_prevents_direct_writes(self):
        for changes in (
            {"email": "malformed.test"},
            {"email": "actor@example.com"},
            {"email": "@tfm.test"},
            {"display_name": " "},
            {"display_name": "x" * 151},
            {"display_name": None},
            {"scope_id": "bad"},
        ):
            with self.subTest(changes=tuple(changes)), self.assertRaises(AccessError) as rejected:
                self.create(**changes)
            self.assertEqual(rejected.exception.code, "validation_error")
        for changes in (
            {"reason": "x" * 501},
            {"delegable": "false"},
            {"capability": "unknown"},
            {"resource_id": "bad"},
        ):
            with self.subTest(changes=tuple(changes)), self.assertRaises(AccessError) as rejected:
                self.grant(**changes)
            self.assertEqual(rejected.exception.code, "validation_error")
        self.assertFalse(Grant.objects.filter(user=self.target).exists())
        self.assertFalse(Link.objects.exists())
        self.assertFalse(MailDelivery.objects.exists())

    def test_technical_failure_rolls_back_account_link_mail_and_success_audit(self):
        def failing_delivery(*args, **kwargs):
            deliver(*args, **kwargs)
            raise TypeError("synthetic-internal-detail")

        with self.assertRaises(TypeError):
            self.create(delivery=failing_delivery)
        self.assertFalse(User.objects.filter(email="new-context@tfm.test").exists())
        self.assertFalse(Link.objects.exists())
        self.assertFalse(MailDelivery.objects.exists())
        self.assertFalse(
            AuditEvent.objects.filter(correlation_id=self.context.correlation_id).exists()
        )

    def test_direct_grant_revoke_and_self_denial_preserve_actor_and_target(self):
        grant = self.grant()
        self.assertEqual(grant.granted_by_id, self.actor.pk)
        capability_services.revoke_capability(self.context, grant.pk, "Retirar sintética")
        grant.refresh_from_db()
        self.assertIsNotNone(grant.revoked_at)
        with self.assertRaises(AccessError) as rejected:
            self.grant(user_id=self.actor.pk)
        self.assertEqual(rejected.exception.code, "permission_denied")
        event = AuditEvent.objects.get(action="grantCapability", outcome="permission_denied")
        self.assertEqual(event.account_id, self.actor.pk)
        self.assertEqual(
            (event.actor_id, event.scope_id, event.correlation_id),
            (self.actor.pk, self.scope.pk, self.context.correlation_id),
        )

    def test_queries_use_explicit_filters_and_current_permissions(self):
        User.objects.create_user(
            "outside@tfm.test", display_name="Otra", scope=self.other_scope, status="active"
        )
        self.assertEqual(list(queries.list_accounts(self.context, search="Destino")), [self.target])
        self.assertFalse(queries.list_accounts(self.context, scope_id=self.other_scope.pk).exists())
        for changes in ({"scope_id": "bad"}, {"status": "bad"}, {"search": object()}):
            with self.subTest(changes=tuple(changes)), self.assertRaises(AccessError):
                queries.list_accounts(self.context, **changes)
        Grant.objects.filter(user=self.actor, capability="accounts.read").delete()
        with self.assertRaises(AccessError) as rejected:
            queries.list_accounts(self.context)
        self.assertEqual(rejected.exception.code, "permission_denied")

    def test_capability_race_keeps_permission_denied_classification(self):
        # Same race as the old locked HTTP service: authentication passed, epoch changed later.
        original_resolver = resolve_actor

        def revoked_actor(context, **kwargs):
            User.objects.filter(pk=self.actor.pk).update(session_epoch=self.actor.session_epoch + 1)
            return original_resolver(context, **kwargs)

        with patch("access.capability_services.resolve_actor", side_effect=revoked_actor):
            with self.assertRaises(AccessError) as rejected:
                self.grant()
        self.assertEqual(rejected.exception.code, "permission_denied")
        self.assertFalse(Grant.objects.filter(user=self.target).exists())

    def test_revoke_race_denial_preserves_known_target_and_single_event(self):
        grant = self.grant()
        initial_resolver = resolve_actor

        def revoked_actor(context, **kwargs):
            if kwargs.get("for_update"):
                User.objects.filter(pk=self.actor.pk).update(
                    session_epoch=self.actor.session_epoch + 1
                )
            return initial_resolver(context, **kwargs)

        with patch("access.capability_services.resolve_actor", side_effect=revoked_actor):
            with self.assertRaises(AccessError) as rejected:
                capability_services.revoke_capability(self.context, grant.pk, "Prueba de carrera")
        self.assertEqual(rejected.exception.code, "permission_denied")
        self.assertEqual(rejected.exception.account_id, self.target.pk)
        grant.refresh_from_db()
        self.assertIsNone(grant.revoked_at)
        self.assertEqual(
            AuditEvent.objects.filter(action="revokeCapability", account=self.target).count(), 1
        )

    def test_bootstrap_uses_domain_email_validation_before_provisioning(self):
        before = (Scope.objects.count(), User.objects.count(), Grant.objects.count())
        for email in ("malformed.test", "@tfm.test", "actor@example.com"):
            with self.subTest(email=email), self.assertRaises(CommandError):
                call_command("bootstrap_local", email=email, stdout=io.StringIO())
        self.assertEqual(
            before, (Scope.objects.count(), User.objects.count(), Grant.objects.count())
        )
