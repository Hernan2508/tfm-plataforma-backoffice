"""Prepared remaining risks: real isolated Redis and legacy migration preservation.

Only run-postgres.ps1's own database/Redis. No persistent QA runtime, SMTP,
clock changes, namespace rotation, key deletion or real-account login.
"""

import hashlib
import json
import uuid
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlsplit

import redis
from access import clock
from access.access_request_rules import fingerprint
from access.context import OperationContext
from access.mail import deliver
from access.models import (
    AccessRequest,
    AccessRequestMail,
    Grant,
    Link,
    MailDelivery,
    User,
)
from access.tokens import issue_link
from access_request_scenarios import PublicAccessRequestHTTP
from django.conf import settings
from django.db import IntegrityError, connection, transaction
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase
from increment_acceptance_scenarios import (
    IncrementFixture,
    IncrementLegacyMigrationAcceptance,
)
from master_samples import matrix_rows
from notifications.models import Notification, NotificationOutbox
from notifications.services import publish_profile_notice


class AccessRequestRealQuota(PublicAccessRequestHTTP):
    def test_real_redis_uniform_email_suppression_origin_429_and_separate_confirmation(
        self,
    ):
        location = urlsplit(settings.REDIS_URL)
        self.assertIn(location.hostname, ("127.0.0.1", "localhost"))
        self.assertTrue(settings.RATE_LIMIT_NAMESPACE.startswith("tfm-security-redis-"))
        namespace = settings.RATE_LIMIT_NAMESPACE + ":access-request:"
        origin = namespace + "origin:" + fingerprint("origin", "127.0.0.1")
        confirm = (
            namespace + "confirm-origin:" + fingerprint("confirm-origin", "127.0.0.1")
        )
        before = self.account_state()
        with redis.Redis.from_url(settings.REDIS_URL, socket_timeout=2) as client:
            self.assertFalse(
                client.exists(origin), "Own runner origin already consumed; never reset"
            )
            self.assertFalse(
                client.exists(confirm),
                "Own confirmation origin already consumed; never reset",
            )
            first_ttl = None
            email = "quota-one@acceptance.test"
            # Fourth same-email attempt remains publicly identical despite its
            # private email ceiling; no account/address change bypasses origin.
            for index in range(5):
                body = self.body(email if index < 4 else "quota-two@acceptance.test")
                response = self.post("/auth/access-requests", body)
                self.assertEqual(response.status_code, 202)
                self.assertEqual(response.json(), {"status": "accepted"})
                if index == 0:
                    first_ttl = client.pttl(origin)
                    self.assertGreater(first_ttl, 0)
            denied = self.post("/auth/access-requests", self.body(email))
            self.assertEqual(denied.status_code, 429)
            self.assertEqual(denied.json()["code"], "rate_limited")
            self.assertGreater(int(denied.headers["Retry-After"]), 0)
            self.assertEqual(int(client.get(origin)), 6)
            self.assertLessEqual(client.pttl(origin), first_ttl)
            self.assertEqual(AccessRequest.objects.count(), 2)
            self.assertEqual(AccessRequestMail.objects.count(), 2)
            confirmation_ttl = None
            for index in range(21):
                response = self.post(
                    "/auth/access-requests/confirm", {"token": "qa-invalid-" + "x" * 40}
                )
                self.assertEqual(response.status_code, 400 if index < 20 else 429)
                self.assertEqual(
                    response.json()["code"],
                    "invalid_link" if index < 20 else "rate_limited",
                )
                if index == 0:
                    confirmation_ttl = client.pttl(confirm)
            self.assertEqual(int(client.get(confirm)), 21)
            self.assertEqual(int(client.get(origin)), 6)
            self.assertGreater(client.pttl(confirm), 0)
            self.assertLessEqual(client.pttl(confirm), confirmation_ttl)
        self.assertEqual(before, self.account_state())


class AccessRequestLegacyMigration(IncrementFixture, TransactionTestCase):
    # Reuse the existing pure SQL snapshot helper, never the previous test.
    legacy_tables = IncrementLegacyMigrationAcceptance.legacy_tables

    def test_0014_and_0005_preserve_all_45_legacy_tables_rows_and_private_files(self):
        draft = self.draft()
        self.add_row(draft, matrix_rows()[0])
        published, _, _ = self.publish(draft)
        self.assertEqual(published.status_code, 200)
        staged, _, _ = self.staging(3)
        self.terminal_export_receipt(staged)
        # Real legacy-shaped notices/outbox and encrypted pending mail, with
        # existing users, grants, publication/import/job history and links.
        event_id = uuid.uuid4()
        with transaction.atomic():
            notice = publish_profile_notice(
                OperationContext(
                    self.reader.pk, self.reader.session_epoch, uuid.uuid4()
                ),
                event_id=event_id,
                kind="profile.updated",
            )
            pending_mail = deliver(
                self.reader, "reset", issue_link(self.reader, "reset"), uuid.uuid4()
            )
        self.assertEqual(pending_mail.status, "pending")
        self.assertTrue(bytes(pending_mail.encrypted_payload))
        self.assertTrue(User.objects.exists())
        self.assertTrue(Grant.objects.exists())
        self.assertTrue(Link.objects.filter(user=self.reader, purpose="reset").exists())
        private_root = Path(self.private_storage.name)

        def files():
            return {
                str(path.relative_to(private_root)): hashlib.sha256(
                    path.read_bytes()
                ).hexdigest()
                for path in private_root.rglob("*")
                if path.is_file()
            }

        private_before = files()
        self.assertTrue(
            private_before, "Preservation requires real synthetic private files"
        )
        latest = MigrationExecutor(connection).loader.graph.leaf_nodes()
        previous = [
            ("access", "0013_mail_transport_intent"),
            (
                "notifications",
                "0004_inboxchange_inboxstate_notificationoutbox_and_more",
            ),
        ]
        try:
            # Reversal is solely fixture preparation in the new test database.
            MigrationExecutor(connection).migrate(previous)
            before = self.legacy_tables()
            # The independent Workloads app remains installed while the
            # historical access migrations are reversed in this isolated DB.
            self.assertEqual(len(before), 48)
            self.assertTrue(
                {
                    "workloads_pretemporalload",
                    "workloads_pretemporalrow",
                    "workloads_workloadbatch",
                }
                <= set(before)
            )
            self.assertFalse(
                any(table.startswith("access_accessrequest") for table in before)
            )
            # Preconditions are read from the previous physical schema, not
            # from new-model projections that already assume access_request_id.
            for table in (
                "access_user",
                "access_grant",
                "access_link",
                "access_maildelivery",
                "access_auditevent",
                "notifications_notification",
                "notifications_notificationoutbox",
                "maestras_version",
                "maestras_importpreview",
                "operations_operationjob",
            ):
                self.assertTrue(before[table]["rows"], table)
            with connection.cursor() as cursor:
                old_columns = connection.introspection.get_table_description(
                    cursor, "notifications_notificationoutbox"
                )
                self.assertFalse(
                    next(
                        column for column in old_columns if column.name == "actor_id"
                    ).null_ok
                )
                cursor.execute(
                    "SELECT actor_id FROM notifications_notificationoutbox WHERE event_id = %s",
                    [event_id],
                )
                self.assertEqual(cursor.fetchone()[0], self.reader.pk)
            MigrationExecutor(connection).migrate(latest)
            after = self.legacy_tables(before)
            for table, expected in before.items():
                if table == "django_migrations":
                    self.assertTrue(
                        set(expected["rows"]).issubset(after[table]["rows"])
                    )
                else:
                    self.assertEqual(after[table], expected, table)
            tables = set(connection.introspection.table_names())
            self.assertEqual(
                tables - set(before),
                {
                    "access_accessrequest",
                    "access_accessrequestarea",
                    "access_accessrequestemailslot",
                    "access_accessrequestverification",
                    "access_accessrequestmail",
                },
            )
            self.assertEqual(len(tables), 53)
            self.assertFalse(AccessRequest.objects.exists())
            self.assertFalse(AccessRequestMail.objects.exists())
            self.assertFalse(Notification.objects.exclude(access_request=None).exists())
            self.assertFalse(NotificationOutbox.objects.filter(actor=None).exists())
            self.assertTrue(
                MailDelivery.objects.filter(
                    pk=pending_mail.pk, user=self.reader, status="pending"
                ).exists()
            )
            self.assertEqual(private_before, files())
            self.assertEqual(MigrationExecutor(connection).migration_plan(latest), [])

            def reject_sql(statement, parameters):
                with (
                    self.assertRaises(IntegrityError) as error,
                    transaction.atomic(),
                    connection.cursor() as cursor,
                ):
                    cursor.execute(statement, parameters)
                self.assertEqual(
                    getattr(error.exception.__cause__, "sqlstate", None), "23514"
                )

            # Only the new kind accepts an accountless actor. Prove both SQL
            # directions and the typed notice FK after preserving old rows.
            reject_sql(
                "UPDATE notifications_notificationoutbox SET actor_id = NULL WHERE event_id = %s",
                [event_id],
            )
            request = AccessRequest.objects.create(
                submission_id=uuid.uuid4(),
                email_hash="a" * 64,
                payload_hash="b" * 64,
                encrypted_payload=b"QA typed constraint fixture",
                expires_at=clock.now() + timedelta(hours=1),
            )
            typed_event = NotificationOutbox.objects.create(
                event_id=uuid.uuid4(),
                actor=None,
                kind="access_request.received",
                reference={"request_id": str(request.pk)},
                fingerprint="c" * 64,
            )
            reject_sql(
                "UPDATE notifications_notificationoutbox SET actor_id = %s WHERE event_id = %s",
                [self.reader.pk, typed_event.pk],
            )
            reject_sql(
                "UPDATE notifications_notification SET access_request_id = %s WHERE id = %s",
                [request.pk, notice.pk],
            )
            reject_sql(
                "UPDATE access_accessrequest SET status = 'approved' WHERE id = %s",
                [request.pk],
            )
            notice.refresh_from_db()
            self.assertIsNone(notice.access_request_id)
            self.assertEqual(
                NotificationOutbox.objects.get(event_id=event_id).actor_id,
                self.reader.pk,
            )
            self.assertEqual(private_before, files())
            print(
                json.dumps(
                    {
                        "check": "access-request-historical-migration",
                        "legacy_tables_preserved": 45,
                        "new_tables": 5,
                        "legacy_rows_exact": True,
                        "legacy_fk_null": True,
                        "legacy_outbox_actor_preserved": True,
                        "typed_sql_checks": 4,
                        "private_files_preserved": len(private_before),
                    }
                )
            )
        finally:
            MigrationExecutor(connection).migrate(latest)
