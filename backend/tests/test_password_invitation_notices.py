"""Focused password composition and owned invitation notices without external mail."""

import json
import os
import string
from unittest.mock import patch
from uuid import uuid4

from django.core.exceptions import ImproperlyConfigured, ValidationError
from django.db import connection, transaction
from django.db.migrations.executor import MigrationExecutor
from django.test import Client, SimpleTestCase, TransactionTestCase, override_settings
from jsonschema import Draft202012Validator, FormatChecker

from access import account_services
from access.context import AuditContext, OperationContext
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
    Membership,
    Scope,
    User,
)
from access.password_services import change_password, confirm_link
from access.policy import load_policy
from access.tokens import issue_link, password_policy, validate_new_password
from notifications.models import Notification
from notifications.queries import inbox_snapshot
from notifications.services import mark_all_read, mark_read, publish_invitation_notice
from tools.dependency_boundaries import cross_module_violations


def focal_password_notice_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_password_invitation_notices.InvitationNoticeTests",
            "tests.test_access.AccessTests.test_mail_failure_diagnostic_and_password_change",
            "tests.test_access.AccessTests.test_invitation_reactivation_retains_id",
            "tests.test_invitation_areas.InvitationAreaTests.test_both_areas_response_list_audit_single_message_and_existing_editor",
        ]
    )


@override_settings(ALLOWED_HOSTS=["testserver"])
class PasswordCompositionTests(SimpleTestCase):
    def test_anonymous_csrf_projection_cookie_no_store_and_policy_source(self):
        from django.conf import settings

        client = Client(enforce_csrf_checks=True)
        response = client.get("/api/v1/auth/csrf")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(set(body), {"csrf_token", "password_policy"})
        self.assertEqual(
            body["password_policy"],
            {
                "min_length": 15,
                "max_length": 128,
                "required_classes": ["uppercase", "digit", "special"],
            },
        )
        self.assertEqual(body["password_policy"], password_policy())
        self.assertTrue(body["csrf_token"])
        self.assertIn("no-store", response["Cache-Control"])
        cookie = response.cookies[settings.CSRF_COOKIE_NAME]
        self.assertEqual(bool(cookie["secure"]), settings.CSRF_COOKIE_SECURE)
        self.assertEqual(cookie["samesite"], settings.CSRF_COOKIE_SAMESITE)
        with override_settings(POLICY={**settings.POLICY, "password_min_length": 18}):
            self.assertEqual(password_policy()["min_length"], 18)
        with override_settings(CSRF_COOKIE_SECURE=True, CSRF_COOKIE_DOMAIN=None):
            secure = Client().get("/api/v1/auth/csrf")
            self.assertTrue(secure.cookies[settings.CSRF_COOKIE_NAME]["secure"])
            self.assertFalse(secure.cookies[settings.CSRF_COOKIE_NAME]["domain"])

    def test_exact_ascii_composition_lengths_confirmation_and_existing_validators(self):
        user = User(email="password-person@tfm.test", display_name="Persona Sintética")

        def validate(value, confirmation=None):
            return validate_new_password(
                user,
                {
                    "new_password": value,
                    "new_password_confirm": value if confirmation is None else confirmation,
                },
            )

        for value in ("A1!bcdefghijklm", "A1!" + "b" * 125, "A1!" + "😀" * 12, " A1!bcdefghijklm "):
            self.assertEqual(validate(value), value)
        for punctuation in string.punctuation:
            self.assertEqual(validate("A1" + punctuation + "b" * 12), "A1" + punctuation + "b" * 12)
        for value in (
            "a1!" + "b" * 15,
            "A!" + "b" * 15,
            "A1" + "b" * 15,
            "A1 " + "b" * 15,
            "Á1!" + "b" * 15,
            "A١!" + "b" * 15,
            "A1—" + "b" * 15,
            "A1!" + "b" * 11,
            "A1!" + "b" * 126,
        ):
            with self.subTest(value=value), self.assertRaises(AccessError) as denied:
                validate(value)
            self.assertEqual(
                (denied.exception.code, denied.exception.status), ("validation_error", 400)
            )
        with self.assertRaises(AccessError):
            validate("A1!" + "b" * 20, "different")
        with patch(
            "access.tokens.validate_password", side_effect=ValidationError("synthetic")
        ) as django_validator:
            with self.assertRaises(AccessError):
                validate("A1!" + "b" * 20)
            django_validator.assert_called_once()

    def test_policy_and_explicit_public_boundary(self):
        from django.conf import settings

        self.assertTrue(
            load_policy(
                os.environ.get(
                    "ACCESS_POLICY_PATH",
                    str(settings.BASE_DIR.parent / "contracts/local-access-policy.json"),
                )
            )["mandatory_composition"]
        )
        with patch(
            "access.policy.Path.read_text", return_value=json.dumps({"schema_version": "invalid"})
        ):
            with self.assertRaises(ImproperlyConfigured):
                load_policy("synthetic")
        self.assertEqual(
            cross_module_violations(
                "from notifications.services import publish_invitation_notice",
                "access.account_services",
            ),
            [],
        )
        self.assertTrue(
            cross_module_violations(
                "from notifications.models import Notification", "access.account_services"
            )
        )


@override_settings(ALLOWED_HOSTS=["testserver"], ACCESS_MAIL_MODE="capture")
class InvitationNoticeTests(TransactionTestCase):
    def setUp(self):
        self.scope = Scope.objects.create(name="notice-invite-synthetic")
        self.area = Area.objects.create(scope=self.scope, code="COM", name="COM")
        self.actor = User.objects.create_user(
            "notice-inviter@tfm.test",
            display_name="Admin sintético",
            scope=self.scope,
            status="active",
        )
        Membership.objects.create(
            user=self.actor, area=self.area, role="administrator", created_by=self.actor
        )
        for cap in ("accounts.create", "accounts.read", "accounts.reactivate"):
            Grant.objects.create(
                user=self.actor,
                scope=self.scope,
                capability=cap,
                granted_by=self.actor,
                reason="Synthetic notice authority",
            )
        self.context = OperationContext(self.actor.pk, self.actor.session_epoch, uuid4())
        self.other = User.objects.create_user(
            "notice-unrelated@tfm.test",
            display_name="Otro sintético",
            scope=self.scope,
            status="active",
        )
        self.other_context = OperationContext(self.other.pk, self.other.session_epoch, uuid4())

    def invite(self):
        return account_services.create_account(
            self.context,
            email="notice-invitee@tfm.test",
            first_name="Nombre",
            last_name="Invitado",
            area_ids=[self.area.pk],
            delivery=deliver,
        )

    def test_create_resend_reactivate_single_owned_generic_notice_each_and_contract(self):
        account = self.invite()
        account_services.resend_invitation(
            self.context, account.pk, "Synthetic resend", delivery=deliver
        )
        account.status = "inactive"
        account.save(update_fields=["status"])
        account_services.reactivate_account(
            self.context, account.pk, "Synthetic reactivation", delivery=deliver
        )
        notices = list(Notification.objects.order_by("created_at"))
        self.assertEqual(len(notices), 3)
        self.assertEqual(MailDelivery.objects.filter(user=account).count(), 3)
        actions = set()
        for notice in notices:
            self.assertEqual(
                (notice.owner_id, notice.kind, notice.title, notice.target_url, notice.resource_id),
                (self.actor.pk, "invitation.requested", "Invitación solicitada", "/users", None),
            )
            self.assertNotIn(account.email, notice.message)
            self.assertNotIn(account.display_name, notice.message)
            self.assertNotIn("entreg", notice.message)
            audit = AuditEvent.objects.get(pk=notice.event_id, actor=self.actor, account=account)
            actions.add(audit.action)
        self.assertEqual(actions, {"account.create", "resendInvitation", "reactivateUser"})
        client = Client()
        client.force_login(self.actor)
        LoginSession.objects.create(
            key=client.session.session_key, user=self.actor, epoch=self.actor.session_epoch
        )
        response = client.get("/api/v1/notifications")
        self.assertEqual(response.status_code, 200, response.content)
        document = contract()
        Draft202012Validator(
            {
                "$ref": "#/components/schemas/NotificationsPage",
                "components": document["components"],
            },
            format_checker=FormatChecker(),
        ).validate(response.json())
        self.assertEqual(response.json()["unread_count"], 3)
        self.assertTrue(all(row["master_context"] is None for row in response.json()["results"]))

    def test_dedup_transaction_owner_and_current_read_authority(self):
        account = self.invite()
        notice = Notification.objects.get()
        with self.assertRaises(RuntimeError):
            publish_invitation_notice(self.context, event_id=notice.event_id)
        with transaction.atomic():
            again = publish_invitation_notice(self.context, event_id=notice.event_id)
        self.assertEqual(again.pk, notice.pk)
        with transaction.atomic(), self.assertRaises(RuntimeError):
            publish_invitation_notice(self.other_context, event_id=notice.event_id)
        self.assertEqual(inbox_snapshot(self.other_context, 1), (0, [], 0))
        with self.assertRaises(AccessError):
            mark_read(self.other_context, notice.pk)
        grant = Grant.objects.get(user=self.actor, capability="accounts.read")
        grant.delete()
        self.assertEqual(inbox_snapshot(self.context, 1), (0, [], 0))
        with self.assertRaises(AccessError):
            mark_read(self.context, notice.pk)
        self.assertEqual(mark_all_read(self.context)["updated_count"], 0)
        notice.refresh_from_db()
        self.assertIsNone(notice.read_at)
        Grant.objects.create(
            user=self.actor,
            scope=self.scope,
            capability="accounts.read",
            granted_by=self.actor,
            reason="Synthetic restore read",
        )
        Membership.objects.filter(user=self.actor).update(role=None)
        self.assertEqual(inbox_snapshot(self.context, 1), (0, [], 0))
        Membership.objects.filter(user=self.actor).update(role="administrator")
        self.assertEqual(inbox_snapshot(self.context, 1)[2], 1)
        mark_read(self.context, notice.pk)
        self.assertEqual(inbox_snapshot(self.context, 1)[2], 0)
        self.assertEqual(account.status, "pending")

    def snapshot(self):
        return [
            list(model.objects.order_by("pk").values())
            for model in (User, Membership, Link, MailDelivery, AuditEvent, Notification, Grant)
        ]

    def test_notice_insert_failure_rolls_back_create_resend_and_reactivate(self):
        original = publish_invitation_notice

        def fail(*args, **kwargs):
            original(*args, **kwargs)
            raise RuntimeError("Synthetic failure after notice insert")

        before = self.snapshot()
        with (
            patch("access.account_services.publish_invitation_notice", side_effect=fail),
            self.assertRaises(RuntimeError),
        ):
            self.invite()
        self.assertEqual(self.snapshot(), before)
        account = self.invite()
        for operation in ("resend", "reactivate"):
            if operation == "reactivate":
                account.status = "inactive"
                account.save(update_fields=["status"])
            before = self.snapshot()
            with (
                patch("access.account_services.publish_invitation_notice", side_effect=fail),
                self.assertRaises(RuntimeError),
            ):
                if operation == "resend":
                    account_services.resend_invitation(
                        self.context, account.pk, "Synthetic resend", delivery=deliver
                    )
                else:
                    account_services.reactivate_account(
                        self.context, account.pk, "Synthetic reactivation", delivery=deliver
                    )
            self.assertEqual(self.snapshot(), before)

    def test_rejected_passwords_preserve_links_password_epoch_and_existing_login(self):
        legacy_password = "legacy phrase without composition"
        self.other.set_password(legacy_password)
        self.other.save(update_fields=["password"])
        client = Client(enforce_csrf_checks=True)
        csrf = client.get("/api/v1/auth/csrf").json()["csrf_token"]
        rejected_csrf = client.post(
            "/api/v1/auth/login",
            json.dumps({"email": self.other.email, "password": legacy_password}),
            content_type="application/json",
        )
        self.assertEqual(rejected_csrf.status_code, 403)
        with patch("access.api.limit"):
            response = client.post(
                "/api/v1/auth/login",
                json.dumps({"email": self.other.email, "password": legacy_password}),
                content_type="application/json",
                HTTP_X_CSRFTOKEN=csrf,
            )
        self.assertEqual(response.status_code, 200, response.content)
        valid = "Valid synthetic 2026!"
        for purpose in ("invitation", "reset", "change"):
            self.other.refresh_from_db()
            self.other.status = "pending" if purpose == "invitation" else "active"
            self.other.save(update_fields=["status"])
            token = issue_link(self.other, "invitation" if purpose == "invitation" else "reset")
            before = self.snapshot()
            for bad in (
                "lowercase synthetic 2026!",
                "Uppercase synthetic!",
                "Uppercase synthetic 2026 ",
            ):
                data = {
                    "token": token,
                    "new_password": bad,
                    "new_password_confirm": bad,
                    "current_password": legacy_password,
                }
                with self.assertRaises(AccessError) as rejected:
                    if purpose == "change":
                        change_password(self.other_context, data, delivery=deliver)
                    else:
                        confirm_link(AuditContext(uuid4()), data, purpose, delivery=deliver)
                self.assertEqual(
                    (rejected.exception.code, rejected.exception.status), ("validation_error", 400)
                )
                self.assertEqual(self.snapshot(), before)
            data = {
                "token": token,
                "new_password": valid,
                "new_password_confirm": valid,
                "current_password": legacy_password,
            }
            if purpose == "change":
                change_password(self.other_context, data, delivery=deliver)
            else:
                confirm_link(AuditContext(uuid4()), data, purpose, delivery=deliver)
            self.other.refresh_from_db()
            self.assertTrue(self.other.check_password(valid))
            self.assertFalse(
                Link.objects.filter(user=self.other, consumed_at__isnull=True).exists()
            )
            self.other.set_password(legacy_password)
            self.other.save(update_fields=["password"])
            self.other_context = OperationContext(self.other.pk, self.other.session_epoch, uuid4())

    def test_choices_migration_preserves_existing_notice_rows(self):
        previous = [
            ("notifications", "0002_notification_resource_id_alter_notification_kind_and_more")
        ]
        executor = MigrationExecutor(connection)
        latest = executor.loader.graph.leaf_nodes()
        try:
            executor.migrate(previous)
            apps = executor.loader.project_state(previous).apps
            model = apps.get_model("notifications", "Notification")
            old = model.objects.create(
                owner_id=self.actor.pk,
                event_id=uuid4(),
                kind="profile.updated",
                title="Synthetic historical notice",
                message="Synthetic unchanged",
            )
            before = model.objects.values().get(pk=old.pk)
            new = [("notifications", "0003_invitation_notice_kind")]
            executor = MigrationExecutor(connection)
            executor.migrate(new)
            migrated = executor.loader.project_state(new).apps.get_model(
                "notifications", "Notification"
            )
            self.assertEqual(migrated.objects.values().get(pk=old.pk), before)
        finally:
            MigrationExecutor(connection).migrate(latest)
