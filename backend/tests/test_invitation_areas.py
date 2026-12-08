"""Atomic multi-area invitations without implicit authority or administrative policy changes."""

import json
from unittest.mock import patch
from uuid import uuid4

from django.test import Client, TransactionTestCase, override_settings

from access import account_services
from access.access_management_queries import editor_state
from access.access_management_services import confirm_access, preview_access
from access.audit import event as audit_event
from access.context import OperationContext
from access.errors import AccessError
from access.mail import deliver
from access.models import (
    Area,
    AuditEvent,
    Grant,
    Link,
    LoginSession,
    MailDelivery,
    Membership,
    Scope,
    User,
)
from access.queries import list_accounts
from access.representations import UserSerializer


@override_settings(ALLOWED_HOSTS=["testserver"], ACCESS_MAIL_MODE="capture")
class InvitationAreaTests(TransactionTestCase):
    def setUp(self):
        self.scopes = [Scope.objects.create(name=f"invite-area-{code}") for code in ("COM", "STC")]
        self.areas = [
            Area.objects.create(scope=scope, code=code, name=code)
            for scope, code in zip(self.scopes, ("COM", "STC"))
        ]
        self.actor = User.objects.create_user(
            "invite-admin@tfm.test",
            scope=self.scopes[0],
            display_name="Admin sintético",
            status="active",
        )
        for area in self.areas:
            Membership.objects.create(
                user=self.actor, area=area, role="administrator", created_by=self.actor
            )
            for capability in (
                "accounts.create",
                "accounts.read",
                "accounts.update",
                "capabilities.read",
                "capabilities.grant",
                "capabilities.revoke",
                "accounts.reactivate",
            ):
                Grant.objects.create(
                    user=self.actor,
                    scope=area.scope,
                    capability=capability,
                    delegable=True,
                    granted_by=self.actor,
                    reason="Synthetic area invitation",
                )
        self.context = OperationContext(self.actor.pk, self.actor.session_epoch, uuid4())
        self.client = Client(enforce_csrf_checks=True)
        self.client.force_login(self.actor)
        LoginSession.objects.create(
            key=self.client.session.session_key, user=self.actor, epoch=self.actor.session_epoch
        )
        self.csrf = self.client.get("/api/v1/auth/csrf").json()["csrf_token"]
        limiter = patch("access.api.limit")
        limiter.start()
        self.addCleanup(limiter.stop)

    def payload(self, areas=None, email="invite-new@tfm.test"):
        return {
            "email": email,
            "first_name": "Nombre",
            "last_name": "Sintético",
            "area_ids": [str(area.pk) for area in (areas if areas is not None else self.areas)],
        }

    def post(self, data):
        return self.client.post(
            "/api/v1/users",
            json.dumps(data),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf,
        )

    def counts(self):
        return tuple(
            model.objects.count() for model in (User, Membership, Link, MailDelivery, Grant)
        )

    def test_both_areas_response_list_audit_single_message_and_existing_editor(self):
        response = self.post(self.payload(list(reversed(self.areas))))
        self.assertEqual(response.status_code, 201, response.content)
        account = User.objects.get(pk=response.json()["id"])
        self.assertEqual(account.scope_id, self.scopes[0].pk)
        self.assertEqual(account.status, "pending")
        self.assertEqual(
            [row["area"]["code"] for row in response.json()["area_memberships"]], ["COM", "STC"]
        )
        self.assertEqual(
            list(Membership.objects.filter(user=account).values_list("role", flat=True)),
            [None, None],
        )
        self.assertFalse(Grant.objects.filter(user=account).exists())
        self.assertEqual(Link.objects.filter(user=account, purpose="invitation").count(), 1)
        self.assertEqual(MailDelivery.objects.filter(user=account, purpose="invitation").count(), 1)
        audits = AuditEvent.objects.filter(account=account, action="membership.initialize")
        self.assertEqual(
            set(audits.values_list("scope_id", flat=True)), set(scope.pk for scope in self.scopes)
        )
        self.assertTrue(all(row.details["role"] is None for row in audits))
        listed = list_accounts(self.context).get(pk=account.pk)
        self.assertEqual(
            UserSerializer(listed, context={"actor": self.actor}).data["area_memberships"],
            response.json()["area_memberships"],
        )
        editor = editor_state(self.context, account.pk)
        self.assertEqual({row["area"]["code"] for row in editor["areas"]}, {"COM", "STC"})
        data = {
            "expected_revision": account.access_revision,
            "area_id": str(self.areas[0].pk),
            "role": "viewer",
            "permissions": [],
            "reason": "Synthetic configuration",
        }
        plan = preview_access(self.context, account.pk, data)
        configured = confirm_access(self.context, account.pk, {**data, "plan_hash": plan["hash"]})
        self.assertEqual(
            set(
                Membership.objects.filter(user=account, ended_at__isnull=True).values_list(
                    "area__code", "role"
                )
            ),
            {("COM", "viewer"), ("STC", None)},
        )
        self.assertEqual(configured.scope_id, self.scopes[0].pk)
        data["expected_revision"] = configured.access_revision
        with self.assertRaises(AccessError) as denied_move:
            preview_access(self.context, account.pk, {**data, "area_id": str(self.areas[1].pk)})
        self.assertEqual(denied_move.exception.status, 409)
        self.assertEqual(Membership.objects.filter(user=account, ended_at__isnull=True).count(), 2)

    def test_single_area_and_both_legacy_forms(self):
        for index, area in enumerate(self.areas):
            response = self.post(self.payload([area], f"invite-single-{index}@tfm.test"))
            self.assertEqual(response.status_code, 201, response.content)
            account = User.objects.get(pk=response.json()["id"])
            self.assertEqual(account.scope_id, area.scope_id)
            self.assertEqual(Membership.objects.filter(user=account).count(), 1)
        for index, identity in enumerate(
            (
                {"first_name": "Nombre", "last_name": "Legado"},
                {"display_name": "Identidad histórica íntegra"},
            )
        ):
            response = self.post(
                {
                    "email": f"invite-legacy-{index}@tfm.test",
                    "scope_id": str(self.scopes[0].pk),
                    **identity,
                }
            )
            self.assertEqual(response.status_code, 201, response.content)
            self.assertEqual(Membership.objects.filter(user_id=response.json()["id"]).count(), 1)
            if index == 1:
                self.assertEqual(User.objects.get(pk=response.json()["id"]).first_name, "")

    def test_invalid_shapes_and_unknown_area_leave_no_business_writes(self):
        base = self.payload()
        cases = [
            {**base, "area_ids": []},
            {**base, "area_ids": [str(self.areas[0].pk)] * 2},
            {**base, "area_ids": [str(uuid4())]},
            {**base, "scope_id": str(self.scopes[0].pk)},
            {**base, "extra": True},
            {**base, "display_name": "Mezcla"},
            {**base, "area_ids": [str(uuid4()) for _ in range(101)]},
            {key: value for key, value in base.items() if key != "last_name"},
        ]
        before = self.counts()
        for data in cases:
            with self.subTest(data=data):
                self.assertIn(self.post(data).status_code, (400, 404))
                self.assertEqual(self.counts(), before)
        for ids in ([], [self.areas[0].pk] * 2):
            with self.assertRaises(AccessError):
                account_services.create_account(
                    self.context,
                    email=base["email"],
                    first_name="Nombre",
                    last_name="Sintético",
                    area_ids=ids,
                    delivery=deliver,
                )
            self.assertEqual(self.counts(), before)

    def test_every_area_requires_capability_and_administrator_and_legacy_without_area_stays_denied(
        self,
    ):
        before = self.counts()
        grant = Grant.objects.get(
            user=self.actor, scope=self.scopes[1], capability="accounts.create"
        )
        grant.delete()
        before = self.counts()
        self.assertEqual(self.post(self.payload()).status_code, 403)
        self.assertEqual(self.counts(), before)
        Grant.objects.create(
            user=self.actor,
            scope=self.scopes[1],
            capability="accounts.create",
            granted_by=self.actor,
            reason="Synthetic restore",
        )
        Membership.objects.filter(user=self.actor, area=self.areas[1]).update(role="supervisor")
        before = self.counts()
        self.assertIn(self.post(self.payload()).status_code, (403, 404))
        self.assertEqual(self.counts(), before)
        scope = Scope.objects.create(name="legacy-no-area")
        Grant.objects.create(
            user=self.actor,
            scope=scope,
            capability="accounts.create",
            granted_by=self.actor,
            reason="Synthetic no-area legacy",
        )
        before = self.counts()
        response = self.post(
            {
                "email": "legacy-no-area@tfm.test",
                "scope_id": str(scope.pk),
                "display_name": "Legacy sin área",
            }
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(self.counts(), before)

    def test_late_delivery_and_second_membership_audit_failure_roll_back_everything(self):
        before = self.counts()

        def late_failure(*args):
            deliver(*args)
            raise RuntimeError("Synthetic failure after queued delivery")

        with self.assertRaises(RuntimeError):
            account_services.create_account(self.context, **self.payload(), delivery=late_failure)
        self.assertEqual(self.counts(), before)
        audits_before = AuditEvent.objects.count()
        initialized = 0

        def second_failure(*args, **kwargs):
            nonlocal initialized
            if args[1] == "membership.initialize":
                initialized += 1
            if initialized == 2:
                raise RuntimeError("Synthetic second membership failure")
            return audit_event(*args, **kwargs)

        with (
            patch("access.account_services.event", side_effect=second_failure),
            self.assertRaises(RuntimeError),
        ):
            account_services.create_account(self.context, **self.payload(), delivery=deliver)
        self.assertEqual(self.counts(), before)
        self.assertEqual(AuditEvent.objects.count(), audits_before)
