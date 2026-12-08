"""Mail worker snapshots and CAS without any SMTP inside row-lock transactions."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from unittest import defaultTestLoader
from unittest.mock import patch

from django.db import close_old_connections, connection, transaction
from django.test import TransactionTestCase, override_settings

from access import clock
from access import mail as queue
from access.models import AuditEvent, Link, MailDelivery, Scope, User
from access.tokens import issue_link
from tests.test_mail_routing import GMAIL


def mail_lock_checks():
    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_mail_worker_locks.MailWorkerLockTests",
            "tests.test_mail_routing.MailRoutingTests",
            "tests.test_access.AccessTests.test_mail_failure_diagnostic_and_password_change",
        ]
    )


@override_settings(**GMAIL, EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend")
class MailWorkerLockTests(TransactionTestCase):
    def setUp(self):
        self.scope = Scope.objects.create(name="mail-lock-synthetic")
        self.real = User.objects.create_user(
            "lock-recipient@example.invalid", scope=self.scope, status="active"
        )
        self.synthetic = User.objects.create_user(
            "lock-recipient@tfm.test", scope=self.scope, status="active"
        )

    def delivery(self, user, purpose="password_changed"):
        return queue.deliver(
            user, purpose, issue_link(user, purpose) if purpose == "reset" else None
        )

    def test_capture_and_gmail_send_outside_atomic_and_release_delivery_user_link_locks(self):
        for user, hook, status in (
            (self.synthetic, "send_mail", "captured"),
            (self.real, "send_gmail", "sent"),
        ):
            delivery = self.delivery(user, "reset")

            def network(*args, **kwargs):
                self.assertFalse(connection.in_atomic_block)

                def independent_transaction():
                    close_old_connections()
                    try:
                        with transaction.atomic():
                            with connection.cursor() as cursor:
                                cursor.execute("SET LOCAL lock_timeout = '500ms'")
                            MailDelivery.objects.select_for_update().get(pk=delivery.pk)
                            account = User.objects.select_for_update().get(pk=user.pk)
                            Link.objects.select_for_update().get(
                                user=account, consumed_at__isnull=True
                            )
                            account.display_name = "Synthetic update during SMTP"
                            account.save(update_fields=["display_name"])
                    finally:
                        close_old_connections()

                with ThreadPoolExecutor(max_workers=1) as pool:
                    pool.submit(independent_transaction).result(timeout=5)
                return 1 if hook == "send_mail" else ("sent", "")

            with patch("access.mail." + hook, side_effect=network) as sent:
                self.assertTrue(queue.process_mail_once())
            sent.assert_called_once()
            delivery.refresh_from_db()
            self.assertEqual((delivery.status, delivery.attempts), (status, 1))
            self.assertIsNotNone(delivery.accepted_at)
            self.assertEqual(bytes(delivery.encrypted_payload), b"")

    def test_revoked_link_before_snapshot_blocks_without_calling_transport(self):
        delivery = self.delivery(self.real, "reset")
        original = queue.claim_delivery

        def revoked_after_claim():
            claim, processed = original()
            Link.objects.filter(user=self.real).update(consumed_at=clock.now())
            return claim, processed

        with (
            patch("access.mail.claim_delivery", side_effect=revoked_after_claim),
            patch("access.mail.send_gmail") as send,
        ):
            self.assertTrue(queue.process_mail_once())
        send.assert_not_called()
        delivery.refresh_from_db()
        self.assertEqual((delivery.status, delivery.error_code), ("blocked", "link_invalidated"))

    def test_stale_result_does_not_overwrite_reconciled_attempt_or_duplicate_audit(self):
        delivery = self.delivery(self.real)

        def other_outcome(envelope):
            self.assertFalse(connection.in_atomic_block)
            MailDelivery.objects.filter(pk=delivery.pk).update(
                status="uncertain", error_code="synthetic_reconciled"
            )
            return "sent", ""

        before = AuditEvent.objects.filter(action="mail.password_changed").count()
        with patch("access.mail.send_gmail", side_effect=other_outcome) as send:
            queue.process_mail_once()
            self.assertFalse(queue.process_mail_once())
        self.assertEqual(send.call_count, 1)
        delivery.refresh_from_db()
        self.assertEqual(
            (delivery.status, delivery.error_code), ("uncertain", "synthetic_reconciled")
        )
        self.assertEqual(AuditEvent.objects.filter(action="mail.password_changed").count(), before)

    def test_capture_crash_keeps_committed_sending_and_becomes_uncertain_without_replay(self):
        delivery = self.delivery(self.synthetic)
        with patch(
            "access.mail.send_mail", side_effect=SystemExit("Synthetic worker stop")
        ) as send:
            with self.assertRaises(SystemExit):
                queue.process_mail_once()
            delivery.refresh_from_db()
            self.assertEqual(delivery.status, "sending")
            MailDelivery.objects.filter(pk=delivery.pk).update(
                attempt_started_at=clock.now() - timedelta(minutes=6)
            )
            self.assertTrue(queue.process_mail_once())
            self.assertFalse(queue.process_mail_once())
        self.assertEqual(send.call_count, 1)
        delivery.refresh_from_db()
        self.assertEqual(
            (delivery.status, delivery.error_code), ("uncertain", "worker_interrupted")
        )

    def test_capture_connect_failure_retry_but_ambiguous_failure_uncertain_and_outer_atomic_denied(
        self,
    ):
        safe = self.delivery(self.synthetic)
        with patch(
            "access.mail.send_mail", side_effect=ConnectionRefusedError("Synthetic connect failure")
        ):
            queue.process_mail_once()
        safe.refresh_from_db()
        self.assertEqual((safe.status, safe.error_code), ("retry", "smtp_unavailable"))
        ambiguous = self.delivery(self.synthetic)
        with patch(
            "access.mail.send_mail", side_effect=TimeoutError("Synthetic unknown DATA outcome")
        ):
            queue.process_mail_once()
        ambiguous.refresh_from_db()
        self.assertEqual(
            (ambiguous.status, ambiguous.error_code), ("uncertain", "worker_outcome_unknown")
        )
        with transaction.atomic(), self.assertRaises(RuntimeError):
            queue.process_mail_once()
        # Historical capture envelopes remain valid for synthetic accounts, without promotion.
        legacy = MailDelivery.objects.create(
            user=self.synthetic,
            purpose="password_changed",
            encrypted_payload=queue.payload_cipher().encrypt(b"Synthetic historical text"),
        )
        with patch("access.mail.send_mail", return_value=1):
            queue.process_mail_once()
        legacy.refresh_from_db()
        self.assertEqual(legacy.status, "captured")
