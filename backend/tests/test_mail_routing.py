"""Mail routing/configuration with synthetic destinations and mocked external SMTP only."""

import json
import smtplib
from datetime import timedelta
from unittest import defaultTestLoader
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.core import mail as django_mail
from django.core.exceptions import ImproperlyConfigured
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import Client, SimpleTestCase, TransactionTestCase, override_settings
from jsonschema import Draft202012Validator, FormatChecker

from access import clock, password_services
from access import mail as queue
from access.configuration_detail_queries import invitation_status
from access.context import AuditContext, OperationContext
from access.contracts import contract
from access.mail_content import render_message
from access.mail_transports import send_gmail
from access.models import (
    Area,
    AuditEvent,
    Grant,
    Link,
    LoginSession,
    MailDelivery,
    Membership,
    RecoveryRequest,
    Scope,
    User,
)
from access.tokens import issue_link
from access.validation import account_email
from config.mail_policy import GMAIL_SECRET_PATH, mail_configuration, read_app_password

ORIGIN = "https://demo.tail000000.ts.net"
SENDER = "synthetic.sender@gmail.com"
GMAIL = {
    "ACCESS_MAIL_MODE": "gmail",
    "ACCESS_MAIL_WORKER": True,
    "ACCESS_MAIL_LINK_ORIGIN": ORIGIN,
    "ACCESS_GMAIL_SENDER": SENDER,
    "GMAIL_APP_PASSWORD": "abcdefghijklmnop",
}


def all_mail_checks():
    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_mail_routing.MailConfigurationTests",
            "tests.test_mail_routing.MailTransportTests",
            "tests.test_mail_routing.MailRoutingTests",
            "tests.test_mail_routing.MailMigrationTests",
            "tests.test_private_origin.PrivateOriginTests",
            "tests.test_access.AccessTests.test_mail_failure_diagnostic_and_password_change",
            "tests.test_access.AccessTests.test_recovery_resolution_is_durable_and_uniform_before_worker",
            "tests.test_access.AccessTests.test_reset_single_use_and_notice",
            "tests.test_access.AccessTests.test_invitation_reactivation_retains_id",
            "tests.test_access.AccessTests.test_expired_altered_wrong_purpose_tokens",
            "tests.test_access.AccessTests.test_token_concurrency_only_one_success",
        ]
    )


def mail_dto_checks():
    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_access.AccessTests.test_contract_response_me",
            "tests.test_mail_routing.MailRoutingTests.test_administrative_delivery_dto_contains_no_payload_or_recipient",
        ]
    )


class MailConfigurationTests(SimpleTestCase):
    def environment(self, **changes):
        return {
            "ACCESS_MAIL_MODE": "gmail",
            "ACCESS_MAIL_LINK_ORIGIN": ORIGIN,
            "ACCESS_GMAIL_SENDER": SENDER,
            **changes,
        }

    def test_capture_default_and_api_never_read_or_require_password(self):
        with patch("config.mail_policy.read_app_password") as read:
            self.assertEqual(mail_configuration({})[:2], ("capture", False))
            value = mail_configuration(
                self.environment(GMAIL_APP_PASSWORD_FILE="/nonexistent/api-must-not-read")
            )
            self.assertIsNone(value[-1])
            self.assertFalse(value[1])
            read.assert_not_called()

    def test_gmail_worker_requires_only_new_mounted_secret_and_strict_policy(self):
        with patch("config.mail_policy.read_app_password", return_value="abcdefghijklmnop") as read:
            value = mail_configuration(self.environment(ACCESS_MAIL_WORKER="true"))
            self.assertTrue(value[1])
            read.assert_called_once_with(GMAIL_SECRET_PATH)
        for changes in (
            {"ACCESS_MAIL_MODE": "smtp"},
            {"ACCESS_MAIL_LINK_ORIGIN": "http://localhost:15173"},
            {"ACCESS_MAIL_LINK_ORIGIN": ORIGIN + "/"},
            {"ACCESS_GMAIL_SENDER": "owner@example.invalid"},
            {"ACCESS_GMAIL_SENDER": ""},
            {"ACCESS_MAIL_WORKER": "yes"},
            {"ACCESS_MAIL_WORKER": "true", "GMAIL_APP_PASSWORD_FILE": "/old-secret"},
        ):
            with self.assertRaises(ImproperlyConfigured):
                mail_configuration(self.environment(**changes))
        with patch("config.mail_policy.Path") as path:
            path.return_value.is_file.return_value = True
            path.return_value.stat.return_value.st_size = 20
            path.return_value.read_text.return_value = "abcd efgh ijkl mnop\n"
            self.assertEqual(read_app_password(GMAIL_SECRET_PATH), "abcdefghijklmnop")
            path.return_value.read_text.return_value = "bad\nsecret"
            with self.assertRaises(ImproperlyConfigured):
                read_app_password(GMAIL_SECRET_PATH)

    def test_templates_use_real_expiry_text_and_escaped_html_without_external_assets(self):
        expiry = clock.now() + timedelta(hours=24)
        value = render_message(
            "invitation",
            ORIGIN,
            "<unsafe>&",
            expiry,
            86400,
            display_name="<script>Sintético</script>",
        )
        self.assertIn("24 horas", value["text"])
        self.assertIn(
            expiry.astimezone(ZoneInfo("America/Lima")).strftime("%H:%M:%S"), value["html"]
        )
        self.assertIn("hora de Lima", value["html"])
        self.assertIn("&lt;script&gt;Sintético&lt;/script&gt;", value["html"])
        self.assertIn("Hola, <script>Sintético</script>", value["text"])
        self.assertIn("BIGIC", value["html"])
        self.assertNotIn("<unsafe>", value["html"])
        self.assertIn("#token=%3Cunsafe%3E%26", value["html"])
        self.assertNotIn("<img", value["html"])
        self.assertNotIn("<script", value["html"])
        self.assertIn(
            "30 minutos", render_message("reset", ORIGIN, "synthetic", expiry, 1800)["text"]
        )


@override_settings(**GMAIL)
class MailTransportTests(SimpleTestCase):
    def envelope(self):
        return {
            "recipient": "recipient@example.invalid",
            "subject": "Asunto sintético",
            "text": "Texto sintético",
            "html": "<p>Texto sintético</p>",
            "sender": SENDER,
        }

    def test_fixed_starttls_sender_and_multipart_accepted_is_not_delivery(self):
        with patch("access.mail_transports.get_connection") as factory:
            factory.return_value.send_messages.return_value = 1
            self.assertEqual(send_gmail(self.envelope()), ("sent", ""))
            self.assertEqual(factory.call_args.kwargs["host"], "smtp.gmail.com")
            self.assertEqual(factory.call_args.kwargs["port"], 587)
            self.assertTrue(factory.call_args.kwargs["use_tls"])
            self.assertFalse(factory.call_args.kwargs["use_ssl"])
            message = factory.return_value.send_messages.call_args.args[0][0]
            self.assertEqual(message.from_email, SENDER)
            self.assertEqual(message.alternatives[0].mimetype, "text/html")

    def test_permanent_and_ambiguous_errors_are_not_retried(self):
        for failure, status in (
            (smtplib.SMTPRecipientsRefused({}), "failed"),
            (smtplib.SMTPDataError(550, b"synthetic"), "failed"),
            (TimeoutError("must not be persisted"), "uncertain"),
        ):
            with patch("access.mail_transports.get_connection") as factory:
                factory.return_value.send_messages.side_effect = failure
                self.assertEqual(send_gmail(self.envelope())[0], status)
        with patch("access.mail_transports.get_connection") as factory:
            factory.return_value.open.side_effect = smtplib.SMTPAuthenticationError(
                535, b"synthetic"
            )
            self.assertEqual(send_gmail(self.envelope()), ("failed", "credential_rejected"))


@override_settings(
    ALLOWED_HOSTS=["testserver"],
    EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
    PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"],
)
class MailRoutingTests(TransactionTestCase):
    def setUp(self):
        self.scope = Scope.objects.create(name="mail-routing-synthetic")
        self.user = User.objects.create_user(
            "recipient@example.invalid",
            "Synthetic-mail-password-2026!",
            scope=self.scope,
            status="active",
        )
        self.synthetic = User.objects.create_user(
            "mail-recipient@tfm.test", scope=self.scope, status="active"
        )
        self.context = AuditContext(uuid4())
        self.external = patch("access.mail.send_gmail", return_value=("sent", ""))
        self.send = self.external.start()
        self.addCleanup(self.external.stop)

    def drain(self):
        for _ in range(10):
            if not queue.process_mail_once():
                break

    @override_settings(**GMAIL)
    def test_synthetic_always_capture_and_legacy_real_never_promoted(self):
        item = queue.deliver(self.synthetic, "reset", issue_link(self.synthetic, "reset"))
        legacy = MailDelivery.objects.create(
            user=self.user,
            purpose="reset",
            encrypted_payload=queue.payload_cipher().encrypt(b"legacy synthetic text"),
        )
        RecoveryRequest.objects.create(
            encrypted_email=queue.payload_cipher().encrypt(self.user.email.encode()),
            correlation_id=uuid4(),
        )
        self.drain()
        item.refresh_from_db()
        legacy.refresh_from_db()
        self.assertEqual((item.transport, item.status), ("capture", "captured"))
        self.assertEqual(legacy.transport, "capture")
        self.assertEqual(legacy.status, "blocked")
        self.send.assert_not_called()
        self.assertEqual(len(django_mail.outbox), 1)
        self.assertEqual(django_mail.outbox[0].to, [self.synthetic.email])

    @override_settings(**GMAIL)
    def test_new_real_origin_sender_bound_and_sent_acceptance_timestamp(self):
        token = issue_link(self.user, "reset")
        item = queue.deliver(self.user, "reset", token)
        value = queue.envelope_for(item)
        self.assertEqual((value["origin"], value["sender"]), (ORIGIN, SENDER))
        self.assertNotIn(token.encode(), bytes(item.encrypted_payload))
        with override_settings(PUBLIC_BASE_URL="http://localhost:15173"):
            self.drain()
        item.refresh_from_db()
        self.assertEqual(item.status, "sent")
        self.assertIsNotNone(item.accepted_at)
        self.assertIsNotNone(item.attempt_started_at)
        self.assertEqual(bytes(item.encrypted_payload), b"")
        self.assertNotIn(token, json.dumps(list(AuditEvent.objects.values("details", "reason"))))

    @override_settings(**GMAIL)
    def test_recovery_keeps_enqueued_origin_and_old_resend_links_do_not_send(self):
        queue.queue_recovery(self.context, self.user.email)
        with override_settings(PUBLIC_BASE_URL="http://localhost:15173"):
            self.assertTrue(queue.process_recovery_once())
        item = MailDelivery.objects.get(user=self.user)
        self.assertEqual(queue.envelope_for(item)["origin"], ORIGIN)
        issue_link(self.user, "reset")
        self.drain()
        item.refresh_from_db()
        self.assertEqual((item.status, item.error_code), ("blocked", "link_invalidated"))
        self.send.assert_not_called()

    @override_settings(**GMAIL)
    def test_expired_ineligible_and_sender_changed_are_blocked(self):
        token = issue_link(self.user, "reset")
        item = queue.deliver(self.user, "reset", token)
        Link.objects.filter(user=self.user).update(expires_at=clock.now())
        self.drain()
        item.refresh_from_db()
        self.assertEqual(item.error_code, "link_expired")
        item = queue.deliver(self.user, "reset", issue_link(self.user, "reset"))
        with override_settings(ACCESS_GMAIL_SENDER="other.sender@gmail.com"):
            self.drain()
        item.refresh_from_db()
        self.assertEqual(item.error_code, "routing_mismatch")
        self.send.assert_not_called()

    @override_settings(**GMAIL)
    def test_ambiguous_and_stranded_sending_are_terminal_without_replay(self):
        item = queue.deliver(self.user, "password_changed")
        self.send.return_value = ("uncertain", "smtp_outcome_unknown")
        self.drain()
        self.drain()
        item.refresh_from_db()
        self.assertEqual(item.status, "uncertain")
        self.assertEqual(self.send.call_count, 1)

    @override_settings(**GMAIL)
    def test_interruption_after_committed_claim_never_automatically_retries(self):
        item = queue.deliver(self.user, "password_changed")
        self.send.side_effect = SystemExit("synthetic worker stop")
        with self.assertRaises(SystemExit):
            queue.process_mail_once()
        item.refresh_from_db()
        self.assertEqual((item.status, item.attempts), ("sending", 1))
        self.send.side_effect = None
        self.drain()
        self.assertEqual(self.send.call_count, 1)
        MailDelivery.objects.filter(pk=item.pk).update(
            attempt_started_at=clock.now() - timedelta(minutes=6)
        )
        self.drain()
        item.refresh_from_db()
        self.assertEqual(item.status, "uncertain")
        self.assertEqual(self.send.call_count, 1)
        stranded = MailDelivery.objects.create(
            user=self.user,
            purpose="password_changed",
            transport="gmail",
            status="sending",
            attempt_started_at=clock.now() - timedelta(minutes=6),
        )
        self.drain()
        stranded.refresh_from_db()
        self.assertEqual(
            (stranded.status, stranded.error_code), ("uncertain", "worker_interrupted")
        )
        self.assertEqual(self.send.call_count, 1)

    @override_settings(ACCESS_MAIL_MODE="capture")
    def test_real_login_and_password_change_work_with_real_mail_disabled(self):
        client = Client(enforce_csrf_checks=True)
        client.get("/api/v1/auth/csrf")
        with patch("access.api.limit"):
            response = client.post(
                "/api/v1/auth/login",
                json.dumps({"email": self.user.email, "password": "Synthetic-mail-password-2026!"}),
                content_type="application/json",
                HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
            )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json()["configuration"]["mail_policy"],
            {"mode": "capture", "recipient_policy": "test_only"},
        )
        password_services.change_password(
            OperationContext(self.user.pk, self.user.session_epoch, uuid4()),
            {
                "current_password": "Synthetic-mail-password-2026!",
                "new_password": "Different synthetic password 2026!",
                "new_password_confirm": "Different synthetic password 2026!",
            },
            delivery=queue.deliver,
        )
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password("Different synthetic password 2026!"))
        item = MailDelivery.objects.get(user=self.user)
        self.assertEqual((item.transport, item.status), ("gmail", "blocked"))
        with self.assertRaises(Exception):
            account_email("new-real@example.invalid")
        self.send.assert_not_called()

    def test_administrative_delivery_dto_contains_no_payload_or_recipient(self):
        area = Area.objects.create(scope=self.scope, code="MAIL-SYN", name="Mail synthetic")
        Membership.objects.create(
            user=self.synthetic, area=area, role="administrator", created_by=self.synthetic
        )
        for capability in ("accounts.read", "accounts.create"):
            Grant.objects.create(
                user=self.synthetic,
                scope=self.scope,
                capability=capability,
                granted_by=self.synthetic,
            )
        self.user.status = "pending"
        self.user.save(update_fields=["status"])
        with override_settings(**GMAIL):
            queue.deliver(self.user, "invitation", issue_link(self.user, "invitation"))
        result = invitation_status(self.synthetic, self.user)["delivery"]
        self.assertEqual(result["transport"], "gmail")
        self.assertEqual(result["status"], "pending")
        self.assertIsNone(result["accepted_at"])
        self.assertFalse(
            {"encrypted_payload", "recipient", "sender", "token", "html"} & result.keys()
        )
        client = Client(enforce_csrf_checks=True)
        client.force_login(self.synthetic)
        LoginSession.objects.create(
            key=client.session.session_key, user=self.synthetic, epoch=self.synthetic.session_epoch
        )
        response = client.get(f"/api/v1/users/{self.user.pk}/access-management")
        self.assertEqual(response.status_code, 200)
        Draft202012Validator(
            {
                "$ref": "#/components/schemas/AccessManagement",
                "components": contract()["components"],
            },
            format_checker=FormatChecker(),
        ).validate(response.json())
        self.assertFalse(response.json()["invitation"]["can_resend"])
        delivery = response.json()["invitation"]["delivery"]
        self.assertFalse(
            {"encrypted_payload", "recipient", "sender", "token", "html"} & delivery.keys()
        )
        foreign_scope = Scope.objects.create(name="mail-foreign-synthetic")
        foreign = User.objects.create_user(
            "foreign@example.invalid", scope=foreign_scope, status="pending"
        )
        self.assertEqual(
            client.get(f"/api/v1/users/{foreign.pk}/access-management").status_code, 404
        )

    @override_settings(ACCESS_MAIL_MODE="capture")
    def test_anonymous_recovery_for_real_known_and_unknown_is_uniform_and_offline(self):
        client = Client(enforce_csrf_checks=True)
        client.get("/api/v1/auth/csrf")
        results = []
        with patch("access.api.limit"):
            for email in (self.user.email, "unknown@example.invalid"):
                response = client.post(
                    "/api/v1/auth/password-reset/request",
                    json.dumps({"email": email}),
                    content_type="application/json",
                    HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
                )
                self.assertEqual(response.status_code, 202)
                results.append(response.json()["message"])
        self.assertEqual(results[0], results[1])
        self.drain()
        self.assertFalse(Link.objects.exists())
        self.assertFalse(MailDelivery.objects.exists())
        self.send.assert_not_called()


class MailMigrationTests(TransactionTestCase):
    def test_legacy_transports_remain_capture_and_ciphertext_history_is_unchanged(self):
        executor = MigrationExecutor(connection)
        latest = executor.loader.graph.leaf_nodes()
        previous = [("access", "0012_session_recognition")]
        try:
            executor.migrate(previous)
            apps = executor.loader.project_state(previous).apps
            scope = apps.get_model("access", "Scope").objects.create(
                name="mail-migration-synthetic"
            )
            user = apps.get_model("access", "User").objects.create(
                email="migration-mail@tfm.test", scope_id=scope.pk
            )
            delivery = apps.get_model("access", "MailDelivery").objects.create(
                user_id=user.pk,
                purpose="invitation",
                encrypted_payload=b"synthetic-ciphertext",
                status="retry",
                attempts=3,
            )
            request = apps.get_model("access", "RecoveryRequest").objects.create(
                encrypted_email=b"synthetic-recovery", correlation_id=uuid4()
            )
            before_delivery = (
                apps.get_model("access", "MailDelivery").objects.values().get(pk=delivery.pk)
            )
            before_request = (
                apps.get_model("access", "RecoveryRequest").objects.values().get(pk=request.pk)
            )
            MigrationExecutor(connection).migrate(latest)
            after = MailDelivery.objects.values().get(pk=delivery.pk)
            self.assertEqual({key: after[key] for key in before_delivery}, before_delivery)
            self.assertEqual(after["transport"], "capture")
            self.assertIsNone(after["attempt_started_at"])
            self.assertIsNone(after["accepted_at"])
            after = RecoveryRequest.objects.values().get(pk=request.pk)
            self.assertEqual({key: after[key] for key in before_request}, before_request)
            self.assertEqual(after["transport"], "capture")
        finally:
            MigrationExecutor(connection).migrate(latest)
