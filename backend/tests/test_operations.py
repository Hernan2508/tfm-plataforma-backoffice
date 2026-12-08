"""Synthetic operations and notification resilience, PostgreSQL only, no SMTP."""

import io
import json
from datetime import timedelta
from unittest.mock import patch
from uuid import uuid4

from django.core import signing
from django.core.management import call_command
from django.db import connection, transaction
from django.test import RequestFactory, SimpleTestCase, TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from jsonschema import Draft202012Validator, FormatChecker

from access import clock
from access.context import OperationContext
from access.contracts import contract
from access.errors import AccessError
from access.models import Area, AuditEvent, Grant, LoginSession, Membership, User
from maestras import draft_services
from maestras.job_operations import safe_csv
from maestras.models import ImportPreview, ResponsibilityDesignation
from maestras.public import publication_notice_contexts
from notifications.changes import SALT, change_snapshot
from notifications.groups import group_snapshot
from notifications.models import InboxState, Notification, NotificationOutbox
from notifications.outbox import distribute_once
from notifications.preferences import get_preferences, update_preferences
from notifications.services import publish_invitation_notice, publish_profile_notice
from operations import services
from operations.health import dependency_status, heartbeat_snapshot
from operations.models import JobArtifact, OperationJob, WorkerHeartbeat
from tests.test_maestras import MasterTests


@override_settings(ALLOWED_HOSTS=["testserver"])
class OperationTests(TransactionTestCase):
    setUp = MasterTests.setUp
    values = MasterTests.values
    add_row = MasterTests.add_row
    csv = MasterTests.csv
    preview = MasterTests.preview
    publish = MasterTests.publish

    def payload(self, kind="export", **extra):
        body = {"request_id": str(uuid4()), "kind": kind}
        if kind == "export":
            body.update(
                context={
                    "kind": "draft",
                    "draft_id": str(self.draft.pk),
                    "expected_revision": self.draft.revision,
                },
                format="xlsx",
            )
        else:
            body.update(draft_id=str(self.draft.pk), expected_revision=self.draft.revision)
        return {**body, **extra}

    def validate_dto(self, job):
        schema = {
            "$ref": "#/components/schemas/OperationJob",
            "components": contract()["components"],
        }
        Draft202012Validator(schema, format_checker=FormatChecker()).validate(services.dto(job))

    def test_export_private_expiry_replay_and_no_publication(self):
        self.add_row()
        body = self.payload()
        job = services.enqueue(self.context, self.master.pk, body)
        self.assertEqual(services.enqueue(self.context, self.master.pk, body).pk, job.pk)
        self.validate_dto(job)
        before = AuditEvent.objects.count()
        self.assertTrue(services.process_once())
        job.refresh_from_db()
        self.assertEqual(job.status, "succeeded")
        self.validate_dto(job)
        content, fmt = services.download(self.context, job.pk)
        self.assertEqual(fmt, "xlsx")
        self.assertTrue(content.startswith(b"PK"))
        self.assertEqual(AuditEvent.objects.count(), before)
        JobArtifact.objects.filter(job=job, kind="export").update(
            expires_at=clock.now() - timedelta(seconds=1)
        )
        with self.assertRaises(AccessError) as error:
            services.download(self.context, job.pk)
        self.assertEqual(error.exception.status, 404)
        self.assertTrue(JobArtifact.objects.filter(job=job).exists())
        with self.assertRaises(AccessError) as error:
            services.enqueue(self.context, self.master.pk, {**body, "format": "csv"})
        self.assertEqual(error.exception.code, "conflict")

    def test_import_upload_then_validate_only_staging(self):
        body = self.payload("import")
        job = services.enqueue(
            self.context,
            self.master.pk,
            body,
            content=self.csv([["B1", "202610", "text"]]),
            file_format="csv",
        )
        self.assertTrue(services.process_once())
        job.refresh_from_db()
        self.assertEqual(job.status, "succeeded", job.error_code)
        self.validate_dto(job)
        preview = ImportPreview.objects.get(pk=job.result["import_id"])
        self.assertEqual(preview.rows.count(), 1)
        self.assertEqual(self.draft.rows.count(), 0)
        self.assertEqual(preview.status, "preview")
        validate = self.payload(
            "validate",
            import_id=str(preview.pk),
            expected_revision=preview.revision,
            expected_draft_revision=self.draft.revision,
        )
        checked = services.enqueue(self.context, self.master.pk, validate)
        services.process_once()
        checked.refresh_from_db()
        self.assertEqual(checked.status, "succeeded", checked.error_code)
        self.validate_dto(checked)
        self.assertEqual(self.draft.rows.count(), 0)

    def test_revocation_cas_and_owner_fail_closed(self):
        self.add_row()
        job = services.enqueue(self.context, self.master.pk, self.payload())
        Grant.objects.filter(user=self.user, capability="masters.export").update(
            revoked_at=clock.now()
        )
        services.process_once()
        job.refresh_from_db()
        self.assertEqual(job.status, "failed")
        self.assertIn(job.error_code, {"not_found", "forbidden"})
        other = User.objects.create_user("other-job@tfm.test", scope=self.scope, status="active")
        with self.assertRaises(AccessError) as error:
            services.owned(OperationContext(other.pk, other.session_epoch, uuid4()), job.pk)
        self.assertEqual(error.exception.status, 404)

    def test_cancel_queued_running_fencing_and_recovery(self):
        queued = services.enqueue(self.context, self.master.pk, self.payload())
        self.assertEqual(services.cancel(self.context, queued.pk).status, "cancelled")
        with self.assertRaises(AccessError):
            services.cancel(self.context, queued.pk)
        job = services.enqueue(self.context, self.master.pk, self.payload())
        claimed = services.claim()
        self.assertEqual(claimed.pk, job.pk)
        services.cancel(self.context, job.pk)
        with self.assertRaises(services.Cancelled):
            services.progress(claimed, 0, None)
        OperationJob.objects.filter(pk=job.pk).update(
            lease_until=clock.now() - timedelta(seconds=1)
        )
        services.process_once()
        job.refresh_from_db()
        self.assertEqual(job.status, "cancelled")
        self.assertFalse(JobArtifact.objects.filter(job=job, kind="export").exists())

    def test_crash_before_atomic_finish_recovers_once_without_duplicate_effects(self):
        job = services.enqueue(
            self.context,
            self.master.pk,
            self.payload("import"),
            content=self.csv([["B1", "202610", "text"]]),
            file_format="csv",
        )
        with patch(
            "operations.services.commit_job", side_effect=SystemExit("synthetic interruption")
        ):
            with self.assertRaises(SystemExit):
                services.process_once()
        self.assertEqual(ImportPreview.objects.count(), 0)
        job.refresh_from_db()
        self.assertEqual(job.status, "running")
        OperationJob.objects.filter(pk=job.pk).update(
            lease_until=clock.now() - timedelta(seconds=1)
        )
        services.process_once()
        services.process_once()
        self.assertEqual(ImportPreview.objects.count(), 1)
        self.assertEqual(
            AuditEvent.objects.filter(action="master.import.create", outcome="success").count(), 1
        )

    def test_stale_revision_rejected_at_commit_no_success(self):
        job = services.enqueue(self.context, self.master.pk, self.payload())
        compute = services.compute_job

        def raced(*args, **kwargs):
            result = compute(*args, **kwargs)
            self.add_row("CONCURRENT")
            return result

        with patch("operations.services.compute_job", side_effect=raced):
            services.process_once()
        job.refresh_from_db()
        self.assertEqual((job.status, job.error_code), ("failed", "conflict"))
        self.assertIsNone(job.result)

    def test_cpu_and_network_free_of_domain_transactions(self):
        job = services.enqueue(self.context, self.master.pk, self.payload())
        original = services.compute_job

        def compute(*args, **kwargs):
            self.assertFalse(connection.in_atomic_block)
            return original(*args, **kwargs)

        with patch("operations.services.compute_job", side_effect=compute):
            services.process_once()
        job.refresh_from_db()
        self.assertEqual(job.status, "succeeded")

    def test_hostile_upload_static_failure_and_no_business_writes(self):
        job = services.enqueue(
            self.context,
            self.master.pk,
            self.payload("import"),
            content=b"not-a-real-xlsx",
            file_format="xlsx",
        )
        services.process_once()
        job.refresh_from_db()
        self.assertEqual(job.error_code, "validation_error")
        self.assertEqual(ImportPreview.objects.count(), 0)
        self.assertNotIn("not-a-real", json.dumps(services.dto(job)))

    def test_csv_formula_rejected_xlsx_text_preserved(self):
        for value in ('=HYPERLINK("https://invalid.test")', "+1", "@SUM(A1)", "\t=1", " \r=1"):
            with self.assertRaises(AccessError):
                safe_csv(self.fields, [{self.fields[0]["id"]: value}])
        self.assertIn(b"ordinary", safe_csv(self.fields, [{self.fields[0]["id"]: "ordinary"}]))
        self.add_row()
        from maestras.files import read_table, write_xlsx

        content = write_xlsx(self.fields, [{f["id"]: "=literal" for f in self.fields}], {})
        _, rows = read_table(content, "xlsx")
        self.assertEqual(rows[0][0], "=literal")

    def test_http_jobs_wrappers_query_and_duplicate_body_guards(self):
        url = f"/api/v1/masters/{self.master.pk}/jobs"
        response = self.client.post(
            url,
            json.dumps(self.payload()),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 202, response.content)
        job_id = response.json()["job"]["id"]
        self.assertEqual(self.client.get(f"/api/v1/jobs/{job_id}").status_code, 200)
        self.assertEqual(self.client.get(f"/api/v1/jobs/{job_id}?unknown=x").status_code, 400)
        response = self.client.post(
            url,
            '{"kind":"export","kind":"import"}',
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 400)

    def test_preferences_groups_cas_history_and_changes_rollback(self):
        initial = change_snapshot(self.context)
        self.assertTrue(initial["reset"])
        with transaction.atomic():
            notice = publish_profile_notice(self.context, event_id=uuid4(), kind="profile.updated")
        while distribute_once():
            pass
        self.assertTrue(change_snapshot(self.context, initial["cursor"])["changed"])
        revision = InboxState.objects.get(owner=self.user).revision
        count, unread, groups = group_snapshot(self.context, 1, "all")
        self.assertEqual((count, unread, len(groups)), (1, 1, 1))
        values = get_preferences(self.context)["preferences"]
        muted = {**values, "profile_updates": False}
        update_preferences(self.context, {"expected_revision": 0, "preferences": muted})
        self.assertEqual(group_snapshot(self.context, 1, "all")[:2], (0, 0))
        notice.refresh_from_db()
        self.assertIsNone(notice.read_at)
        with self.assertRaises(AccessError):
            update_preferences(self.context, {"expected_revision": 0, "preferences": values})
        update_preferences(self.context, {"expected_revision": 1, "preferences": values})
        self.assertEqual(group_snapshot(self.context, 1, "all")[:2], (1, 1))
        before = NotificationOutbox.objects.count()
        try:
            with transaction.atomic():
                publish_profile_notice(self.context, event_id=uuid4(), kind="profile.updated")
                raise RuntimeError("rollback")
        except RuntimeError:
            pass
        self.assertEqual(NotificationOutbox.objects.count(), before)
        self.assertEqual(InboxState.objects.get(owner=self.user).revision, revision)

    def test_cursor_owner_expiry_epoch_and_bad_input(self):
        initial = change_snapshot(self.context)["cursor"]
        self.assertFalse(change_snapshot(self.context, initial)["changed"])
        foreign = signing.dumps({"owner": str(uuid4()), "epoch": 0, "revision": 0}, salt=SALT)
        for cursor in ("bad", foreign, "x" * 1025):
            with self.assertRaises(AccessError):
                change_snapshot(self.context, cursor)
        with patch("django.core.signing.time.time", return_value=clock.now().timestamp() + 901):
            self.assertTrue(change_snapshot(self.context, initial)["reset"])
        obsolete = signing.dumps(
            {"owner": str(self.user.pk), "epoch": 999, "revision": 0}, salt=SALT
        )
        self.assertTrue(change_snapshot(self.context, obsolete)["reset"])

    def test_legacy_foreign_event_and_kind_remain_rejected(self):
        other = User.objects.create_user(
            "foreign-notice@tfm.test", scope=self.scope, status="active"
        )
        for kind in ("profile.updated", "invitation.requested"):
            event = uuid4()
            Notification.objects.create(
                owner=other, event_id=event, kind=kind, title="static", message="static"
            )
            with self.assertRaises(RuntimeError), transaction.atomic():
                if kind == "profile.updated":
                    publish_profile_notice(self.context, event_id=event, kind=kind)
                else:
                    publish_invitation_notice(self.context, event_id=event)
        with transaction.atomic():
            event = uuid4()
            publish_profile_notice(self.context, event_id=event, kind="profile.updated")
        with self.assertRaises(RuntimeError), transaction.atomic():
            publish_profile_notice(self.context, event_id=event, kind="profile.photo.removed")

    def test_fanout_authorized_current_responsible_and_verified_context(self):
        area = Area.objects.create(scope=self.scope, code="SYNTHETIC", name="Synthetic")
        Membership.objects.create(
            user=self.user, area=area, role="administrator", created_by=self.user
        )
        recipient = User.objects.create_user(
            "recipient@tfm.test", scope=self.scope, status="active"
        )
        Membership.objects.create(user=recipient, area=area, role="viewer", created_by=self.user)
        ResponsibilityDesignation.objects.create(
            master=self.master, responsible=recipient, assigned_by=self.user
        )
        Grant.objects.create(
            user=recipient,
            scope=self.scope,
            resource_id=self.master.pk,
            capability="masters.read",
            granted_by=self.user,
            reason="Synthetic",
        )
        self.add_row()
        draft_services.validate_draft(
            self.context, self.master.pk, self.draft.pk, {"expected_revision": self.draft.revision}
        )
        self.publish()
        while distribute_once():
            pass
        notices = Notification.objects.filter(owner=recipient, kind="master.published")
        self.assertEqual(notices.count(), 1)
        notice = notices.get()
        ctx = OperationContext(recipient.pk, recipient.session_epoch, uuid4())
        self.assertIn(
            notice.event_id,
            publication_notice_contexts(
                ctx, {notice.event_id: (self.master.pk, notice.target_url)}
            ),
        )
        self.assertEqual(
            publication_notice_contexts(ctx, {notice.event_id: (self.master.pk, "/wrong")}), {}
        )
        self.assertEqual(
            publication_notice_contexts(ctx, {uuid4(): (self.master.pk, notice.target_url)}), {}
        )
        self.assertFalse(distribute_once())
        Grant.objects.filter(user=recipient).update(revoked_at=clock.now())
        self.assertEqual(
            publication_notice_contexts(
                ctx, {notice.event_id: (self.master.pk, notice.target_url)}
            ),
            {},
        )

    @override_settings(
        NOTIFICATIONS_SSE_ENABLED=True,
        NOTIFICATIONS_SSE_PROCESS_LIMIT=2,
        NOTIFICATIONS_SSE_GLOBAL_LIMIT=4,
    )
    def test_sse_quota_close_revoke_and_no_session_activity(self):
        from notifications.streams import InboxStream

        registry = LoginSession.objects.get(user=self.user)
        initial = registry.activity_at
        stream = InboxStream(self.context, registry.key, None)
        with self.assertRaises(AccessError) as error:
            InboxStream(self.context, registry.key, None)
        self.assertEqual(error.exception.status, 429)
        self.assertIn(b"inbox.changed", next(stream))
        stream.close()
        self.assertIsNone(InboxState.objects.get(owner=self.user).stream_lease)
        registry.refresh_from_db()
        self.assertEqual(registry.activity_at, initial)
        stream = InboxStream(self.context, registry.key, None)
        LoginSession.objects.filter(pk=registry.key).update(revoked_at=clock.now())
        self.assertIn(b"access.revoked", next(stream))
        stream.close()

    def test_readiness_worker_and_retention_readonly(self):
        with patch("operations.health.redis.Redis.from_url") as client:
            client.return_value.ping.return_value = True
            self.assertTrue(all(dependency_status().values()))
        with patch("operations.health.readiness_status", return_value=False):
            response = self.client.get("/ready")
            self.assertEqual(response.status_code, 503)
            self.assertEqual(response.json(), {"status": "not_ready"})
        with patch("operations.health.readiness_status", return_value=True):
            self.assertEqual(self.client.get("/ready").json(), {"status": "ready"})
        WorkerHeartbeat.objects.create(role="jobs", seen_at=clock.now() - timedelta(seconds=61))
        self.assertFalse(heartbeat_snapshot("jobs")["jobs"]["alive"])
        before = OperationJob.objects.count()
        output = io.StringIO()
        call_command("retention_inventory", "--dry-run", "--json", stdout=output)
        self.assertEqual(OperationJob.objects.count(), before)
        self.assertTrue(json.loads(output.getvalue())["dry_run"])

    def test_metadata_cache_identity_scope_and_measured_sql(self):
        from operations.metadata_cache import metadata
        from operations.observability import measured

        loads = []

        def loader():
            loads.append(1)
            return {"id": str(uuid4())}

        with override_settings(METADATA_CACHE_ENABLED=True):
            first = metadata(self.context, 0, self.master.pk, 0, loader)
            self.assertEqual(metadata(self.context, 0, self.master.pk, 0, loader), first)
            self.assertNotEqual(metadata(self.context, 1, self.master.pk, 0, loader), first)
        with measured("metadata.read") as metrics:
            with connection.cursor() as cursor:
                cursor.execute("SELECT 1")
        self.assertEqual(metrics["queries"], 1)
        with connection.cursor() as cursor:
            cursor.execute(
                "EXPLAIN (FORMAT JSON) SELECT id FROM operations_operationjob WHERE status=%s ORDER BY created_at LIMIT 1",
                ["queued"],
            )
            self.assertIsInstance(cursor.fetchone()[0], list)

    def test_heartbeat_independent_of_busy_worker_and_no_fake_progress(self):
        import time

        from operations.health import Heartbeat

        with Heartbeat(["jobs"], interval=0.02) as pulse:
            first = WorkerHeartbeat.objects.get(pk=pulse.ids["jobs"]).seen_at
            deadline = time.monotonic() + 2
            while time.monotonic() < deadline:
                current = WorkerHeartbeat.objects.get(pk=pulse.ids["jobs"])
                if current.seen_at > first:
                    break
                time.sleep(0.01)
            self.assertGreater(current.seen_at, first)
            self.assertIsNone(current.progressed_at)
        self.assertFalse(pulse.thread.is_alive())

    def test_group_cardinality_bounded_sql_and_unread_target(self):
        with transaction.atomic():
            for _ in range(25):
                publish_profile_notice(self.context, event_id=uuid4(), kind="profile.updated")
        with CaptureQueriesContext(connection) as queries:
            count, unread, groups = group_snapshot(self.context, 1, "all")
        self.assertEqual((count, unread, groups[0]["count"]), (1, 25, 25))
        self.assertLess(len(queries), 20)
        print("Synthetic inbox grouping: rows=25 queries=" + str(len(queries)))
        prefs = get_preferences(self.context)["preferences"]
        update_preferences(
            self.context, {"expected_revision": 0, "preferences": {**prefs, "grouping": False}}
        )
        count, unread, groups = group_snapshot(self.context, 1, "all")
        self.assertEqual((count, unread, len(groups)), (25, 25, 20))
        self.assertEqual(len(group_snapshot(self.context, 2, "all")[2]), 5)


def operation_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_operations.OperationTests",
            "tests.test_operations.ReceiptTests",
            "tests.test_maestras.MasterTests.test_staging_keeps_duplicates_and_originals_until_explicit_correct_confirm",
        ]
    )


@override_settings(
    EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend", ALLOWED_HOSTS=["testserver"]
)
class ReceiptTests(TransactionTestCase):
    password = "Synthetic-Receipt-2026!"

    def setUp(self):
        from tests.test_access import AccessTests

        AccessTests.setUp(self)

    def test_create_user_header_replay_auth_changed_payload_and_single_side_effect(self):
        from access.account_services import create_account
        from access.mail import deliver
        from access.models import MailDelivery
        from operations.models import IdempotencyReceipt

        context = OperationContext(self.admin.pk, self.admin.session_epoch, uuid4())
        request_id = uuid4()
        payload = {
            "email": "receipt@tfm.test",
            "first_name": "Synthetic",
            "last_name": "Receipt",
            "scope_id": str(self.a.pk),
        }
        account = create_account(context, **payload, request_id=request_id, delivery=deliver)
        before = (
            AuditEvent.objects.count(),
            MailDelivery.objects.count(),
            Notification.objects.count(),
        )
        self.assertEqual(
            create_account(context, **payload, request_id=request_id, delivery=deliver).pk,
            account.pk,
        )
        self.assertEqual(
            before,
            (
                AuditEvent.objects.count(),
                MailDelivery.objects.count(),
                Notification.objects.count(),
            ),
        )
        self.assertEqual(IdempotencyReceipt.objects.get().result, {"account_id": str(account.pk)})
        with self.assertRaises(AccessError) as error:
            create_account(
                context,
                **{**payload, "email": "changed@tfm.test"},
                request_id=request_id,
                delivery=deliver,
            )
        self.assertEqual(error.exception.code, "conflict")
        Grant.objects.filter(user=self.admin, capability="accounts.create").update(
            revoked_at=clock.now()
        )
        with self.assertRaises(AccessError):
            create_account(context, **payload, request_id=request_id, delivery=deliver)


@override_settings(ALLOWED_HOSTS=["testserver"])
class HardeningTests(TransactionTestCase):
    setUp = MasterTests.setUp
    payload = OperationTests.payload
    csv = MasterTests.csv

    def test_admission_quota_replay_and_storage_reject_before_write(self):
        with override_settings(JOBS_PENDING_PER_OWNER=1):
            payload = self.payload()
            job = services.enqueue(self.context, self.master.pk, payload)
            self.assertEqual(services.enqueue(self.context, self.master.pk, payload).pk, job.pk)
            with self.assertRaises(AccessError) as error:
                services.enqueue(
                    self.context,
                    self.master.pk,
                    self.payload("import"),
                    content=b"a\nb\n",
                    file_format="csv",
                )
            self.assertEqual(error.exception.code, "service_unavailable")
            self.assertEqual(JobArtifact.objects.count(), 0)
        with override_settings(JOBS_STORAGE_BYTES=1):
            with self.assertRaises(AccessError):
                services.enqueue(self.context, self.master.pk, self.payload())
        self.assertEqual(OperationJob.objects.count(), 1)

    def test_correlation_and_whitelisted_logs_no_cell_path_or_address(self):
        job = services.enqueue(self.context, self.master.pk, self.payload())
        self.assertEqual(job.correlation_id, self.context.correlation_id)
        with self.assertLogs("operations", level="INFO") as output:
            services.process_once()
        for record in output.records:
            message = json.loads(record.getMessage())
            self.assertEqual(message["correlation_id"], str(self.context.correlation_id))
            self.assertEqual(
                set(message),
                {"event", "operation", "state", "correlation_id", "job_id", "error_code"},
            )
            self.assertNotIn(self.user.email, record.getMessage())
            self.assertNotIn(self.temp.name, record.getMessage())

    def test_parallel_claims_and_outbox_deliver_once(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier

        from django.db import close_old_connections

        job = services.enqueue(self.context, self.master.pk, self.payload())
        barrier = Barrier(2)

        def worker():
            close_old_connections()
            try:
                barrier.wait(timeout=5)
                result = services.claim()
                return str(result.pk) if result else None
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: worker(), range(2)))
        self.assertEqual(results.count(str(job.pk)), 1)
        with transaction.atomic():
            for _ in range(2):
                publish_profile_notice(self.context, event_id=uuid4(), kind="profile.updated")
        barrier = Barrier(2)

        def distribute():
            close_old_connections()
            try:
                barrier.wait(timeout=5)
                return distribute_once()
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(list(pool.map(lambda _: distribute(), range(2))), [True, True])
        self.assertFalse(distribute_once())
        self.assertEqual(InboxState.objects.get(owner=self.user).revision, 2)
        self.assertEqual(Notification.objects.count(), 2)

    def test_cache_ttl_and_size_bound(self):
        from operations.metadata_cache import metadata

        calls = []

        def load():
            calls.append(1)
            return {"version": len(calls)}

        with (
            override_settings(METADATA_CACHE_ENABLED=True),
            patch("operations.metadata_cache.time.monotonic", return_value=100),
        ):
            first = metadata(self.context, 0, self.master.pk, 0, load)
        with (
            override_settings(METADATA_CACHE_ENABLED=True),
            patch("operations.metadata_cache.time.monotonic", return_value=131),
        ):
            self.assertNotEqual(metadata(self.context, 0, self.master.pk, 0, load), first)

            def big():
                return {"large": "x" * 65537, "version": len(calls)}

            metadata(self.context, 0, self.master.pk, 1, big)
            from operations.metadata_cache import _entries

            self.assertNotIn(
                (self.context.actor_id, self.context.session_epoch, 0, self.master.pk, 1), _entries
            )

    def test_ready_timeouts_and_worker_interface_without_mail(self):
        with (
            patch("operations.health.psycopg.connect") as connect,
            patch("operations.health.redis.Redis.from_url"),
        ):
            connect.return_value.__enter__.return_value.cursor.return_value.__enter__.return_value.fetchone.return_value = (
                1,
            )
            dependency_status()
            self.assertEqual(connect.call_args.kwargs["connect_timeout"], 2)
            self.assertIn("statement_timeout=1000", connect.call_args.kwargs["options"])
        with (
            override_settings(ACCESS_MAIL_WORKER=False),
            patch(
                "operations.management.commands.platform_worker.process_once", return_value=False
            ),
            patch(
                "operations.management.commands.platform_worker.distribute_once", return_value=False
            ),
        ):
            with self.assertLogs("operations", level="INFO") as output:
                call_command("platform_worker", "--once")
            self.assertIn("jobs.process", " ".join(output.output))
            self.assertNotIn("job.import", " ".join(output.output))
        self.assertTrue(heartbeat_snapshot("jobs")["jobs"]["alive"])
        self.assertTrue(heartbeat_snapshot("signals")["signals"]["alive"])

    def test_source_export_original_period_without_override(self):
        from maestras.files import read_table
        from maestras.models import SourceFile
        from maestras.public import store_job_file

        content = self.csv([["B1", "202609", "original"]])
        path, sha = store_job_file(content, "csv")
        source = SourceFile.objects.create(
            master=self.master,
            name="Synthetic.csv",
            period="2026-10",
            original_period="202609",
            period_override="2026-10",
            sha256=sha,
            format="csv",
            original_path=path,
            schema=self.draft.schema,
        )
        job = services.enqueue(
            self.context,
            self.master.pk,
            self.payload(context={"kind": "source", "source_id": str(source.pk)}),
        )
        services.process_once()
        job.refresh_from_db()
        self.assertEqual(job.status, "succeeded", job.error_code)
        exported, fmt = services.download(self.context, job.pk)
        _, rows = read_table(exported, fmt)
        self.assertEqual(rows[0][1], "202609")

    def test_notification_migration_preserves_existing_rows_without_backfill(self):
        from django.db.migrations.executor import MigrationExecutor

        executor = MigrationExecutor(connection)
        latest = executor.loader.graph.leaf_nodes()
        old = ("notifications", "0003_invitation_notice_kind")
        new = ("notifications", "0004_inboxchange_inboxstate_notificationoutbox_and_more")
        try:
            executor.migrate([old])
            old_model = executor.loader.project_state([old]).apps.get_model(
                "notifications", "Notification"
            )
            notice = old_model.objects.create(
                owner_id=self.user.pk,
                event_id=uuid4(),
                kind="profile.updated",
                title="Static",
                message="Static",
                read_at=clock.now(),
            )
            before = old_model.objects.values().get(pk=notice.pk)
            executor = MigrationExecutor(connection)
            executor.migrate([new])
            apps = executor.loader.project_state([new]).apps
            self.assertEqual(
                apps.get_model("notifications", "Notification").objects.values().get(pk=notice.pk),
                before,
            )
            self.assertEqual(
                apps.get_model("notifications", "NotificationOutbox").objects.count(), 0
            )
        finally:
            MigrationExecutor(connection).migrate(latest)


def hardening_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        ["tests.test_operations.HardeningTests", "tests.test_operations.ReceiptTests"]
    )


@override_settings(
    ALLOWED_HOSTS=["testserver"],
    NOTIFICATIONS_SSE_ENABLED=True,
    NOTIFICATIONS_SSE_PROCESS_LIMIT=2,
    NOTIFICATIONS_SSE_GLOBAL_LIMIT=4,
)
class StreamBoundaryTests(TransactionTestCase):
    setUp = MasterTests.setUp

    def test_revocation_after_headers_emits_event_and_releases_slot(self):
        from notifications.streams import InboxStream

        registry = LoginSession.objects.get(user=self.user)
        stream = InboxStream(self.context, registry.key, None)
        self.assertIn(b"inbox.changed", next(stream))
        with (
            patch("notifications.streams.time.sleep"),
            patch(
                "notifications.streams.change_snapshot",
                side_effect=AccessError("not_authenticated", 403),
            ),
        ):
            self.assertEqual(next(stream), b"event: access.revoked\ndata: {}\n\n")
            with self.assertRaises(StopIteration):
                next(stream)
        self.assertIsNone(InboxState.objects.get(owner=self.user).stream_lease)
        stream.close()

    def test_locked_inbox_admission_times_out_without_slot_leak(self):
        import time
        from concurrent.futures import ThreadPoolExecutor
        from threading import Event

        from django.db import close_old_connections

        from notifications import streams

        InboxState.objects.create(owner=self.user)
        locked, release = Event(), Event()
        owner_id = self.user.pk

        def hold():
            close_old_connections()
            try:
                with transaction.atomic():
                    InboxState.objects.select_for_update().get(owner_id=owner_id)
                    locked.set()
                    release.wait(5)
            finally:
                close_old_connections()

        before = streams._active
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(hold)
            self.assertTrue(locked.wait(3))
            start = time.monotonic()
            try:
                with self.assertRaises(AccessError) as error:
                    streams.InboxStream(
                        self.context, LoginSession.objects.get(user=self.user).key, None
                    )
                self.assertEqual(error.exception.status, 503)
                self.assertLess(time.monotonic() - start, 4)
                self.assertEqual(streams._active, before)
            finally:
                release.set()
                future.result(timeout=3)

    def test_global_and_process_admission_are_finite(self):
        from notifications.streams import InboxStream

        registry = LoginSession.objects.get(user=self.user)
        stream = InboxStream(self.context, registry.key, None)
        other = User.objects.create_user("stream-other@tfm.test", scope=self.scope, status="active")
        context = OperationContext(other.pk, other.session_epoch, uuid4())
        try:
            with override_settings(NOTIFICATIONS_SSE_GLOBAL_LIMIT=1):
                with self.assertRaises(AccessError) as error:
                    InboxStream(context, "unused", None)
                self.assertEqual(error.exception.status, 429)
            with override_settings(NOTIFICATIONS_SSE_PROCESS_LIMIT=1):
                with self.assertRaises(AccessError) as error:
                    InboxStream(context, "unused", None)
                self.assertEqual(error.exception.status, 429)
        finally:
            stream.close()

    def test_historical_failure_inventory_is_not_permanent_active_alert(self):
        from operations.health import operational_snapshot

        job = services.enqueue(self.context, self.master.pk, OperationTests.payload(self))
        OperationJob.objects.filter(pk=job.pk).update(
            status="failed",
            error_code="validation_error",
            updated_at=clock.now() - timedelta(days=1),
        )
        with patch(
            "operations.health.dependency_status",
            return_value={"database": True, "limiter": True, "private_storage": True},
        ):
            result = operational_snapshot()
        self.assertEqual(result["queues"]["jobs_failed"], 1)
        self.assertEqual(result["queues"]["jobs_failed_recent"], 0)
        self.assertNotIn("jobs_failed_recent", result["alerts"])
        self.assertIsNone(result["queues"]["jobs_oldest_pending_seconds"])


def operations_full_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_operations.OperationTests",
            "tests.test_operations.ReceiptTests",
            "tests.test_operations.HardeningTests",
            "tests.test_operations.StreamBoundaryTests",
            "tests.test_maestras.MasterTests.test_staging_keeps_duplicates_and_originals_until_explicit_correct_confirm",
        ]
    )


@override_settings(ALLOWED_HOSTS=["testserver"])
class FinalBoundaryTests(TransactionTestCase):
    setUp = MasterTests.setUp
    payload = OperationTests.payload
    csv = MasterTests.csv

    def test_multipart_flat_upload_contract_and_no_automatic_confirmation(self):
        from django.core.files.uploadedfile import SimpleUploadedFile

        body = {
            "request_id": str(uuid4()),
            "kind": "import",
            "draft_id": str(self.draft.pk),
            "expected_revision": str(self.draft.revision),
            "file": SimpleUploadedFile(
                "synthetic.csv", self.csv([["B1", "202610", "text"]]), content_type="text/csv"
            ),
        }
        response = self.client.post(
            f"/api/v1/masters/{self.master.pk}/jobs",
            body,
            HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 202, response.content)
        job = OperationJob.objects.get(pk=response.json()["job"]["id"])
        services.process_once()
        job.refresh_from_db()
        self.assertEqual(job.status, "succeeded", job.error_code)
        self.assertEqual(self.draft.rows.count(), 0)
        self.assertEqual(ImportPreview.objects.get(pk=job.result["import_id"]).status, "preview")

    def test_source_import_override_and_terminal_replay_current_authority_without_old_cas(self):
        from maestras.models import Draft, SourceFile
        from maestras.public import store_job_file

        content = self.csv([["B1", "202609", "original"]])
        path, sha = store_job_file(content, "csv")
        source = SourceFile.objects.create(
            master=self.master,
            name="Synthetic.csv",
            period="2026-10",
            original_period="202609",
            period_override="2026-10",
            sha256=sha,
            format="csv",
            original_path=path,
            schema=self.draft.schema,
        )
        body = self.payload("import", source_id=str(source.pk))
        job = services.enqueue(self.context, self.master.pk, body)
        services.process_once()
        job.refresh_from_db()
        self.assertEqual(job.status, "succeeded", job.error_code)
        row = ImportPreview.objects.get(pk=job.result["import_id"]).rows.get()
        period = self.fields[1]["id"]
        self.assertEqual(row.values[period], "202610")
        self.assertEqual(row.original_values[period], "202609")
        Draft.objects.filter(pk=self.draft.pk).update(status="published", revision=100)
        self.assertEqual(services.owned(self.context, job.pk).pk, job.pk)
        self.assertEqual(services.enqueue(self.context, self.master.pk, body).pk, job.pk)
        Grant.objects.filter(user=self.user, capability="masters.import").update(
            revoked_at=clock.now()
        )
        with self.assertRaises(AccessError):
            services.enqueue(self.context, self.master.pk, body)

    def test_operational_ages_recent_mail_vs_historical_and_db_down(self):
        from access.models import MailDelivery
        from operations.health import operational_snapshot

        old = clock.now() - timedelta(days=1)
        MailDelivery.objects.create(
            user=self.user,
            purpose="invitation",
            status="failed",
            created_at=old,
            attempt_started_at=old,
        )
        MailDelivery.objects.create(
            user=self.user,
            purpose="invitation",
            status="pending",
            created_at=old,
            next_attempt_at=clock.now() - timedelta(seconds=70),
        )
        with patch(
            "operations.health.dependency_status",
            return_value={"database": True, "limiter": True, "private_storage": True},
        ):
            result = operational_snapshot()
        self.assertEqual(result["queues"]["mail_failed"], 1)
        self.assertEqual(result["queues"]["mail_failed_recent"], 0)
        self.assertNotIn("mail_failed_recent", result["alerts"])
        self.assertIn("mail_backlog", result["alerts"])
        self.assertGreaterEqual(result["queues"]["mail_oldest_pending_seconds"], 86400)
        with patch(
            "operations.health.dependency_status",
            return_value={"database": False, "limiter": True, "private_storage": True},
        ):
            self.assertEqual(operational_snapshot()["alerts"], ["database_unavailable"])
        output = io.StringIO()
        call_command("retention_inventory", "--dry-run", stdout=output)
        self.assertEqual(json.loads(output.getvalue())["classes"]["versions"]["action"], "preserve")

    def test_outbox_transient_failure_finite_retry_and_no_partial_revision(self):
        with transaction.atomic():
            publish_profile_notice(self.context, event_id=uuid4(), kind="profile.updated")
        with patch(
            "notifications.outbox.distribute_claim",
            side_effect=RuntimeError("private source value"),
        ):
            for _ in range(5):
                self.assertTrue(distribute_once())
                NotificationOutbox.objects.update(available_at=clock.now() - timedelta(seconds=1))
        item = NotificationOutbox.objects.get()
        self.assertEqual(
            (item.status, item.attempts, item.error_code), ("failed", 5, "service_unavailable")
        )
        self.assertFalse(InboxState.objects.filter(owner=self.user).exists())
        self.assertFalse(distribute_once())


def final_boundary_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_operations.FinalBoundaryTests",
            "tests.test_operations.OperationTests.test_group_cardinality_bounded_sql_and_unread_target",
        ]
    )


def unicode_csv_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_master_files.MasterFileTests.test_generated_csv_unicode_formula_prefixes_and_exact_xlsx_text",
            "tests.test_master_files.MasterFileTests.test_export_dangerous_strings_are_text_and_metadata_is_bound",
            "tests.test_operations.OperationTests.test_csv_formula_rejected_xlsx_text_preserved",
            "tests.test_operations.HardeningTests.test_source_export_original_period_without_override",
            "tests.test_operations.FinalBoundaryTests.test_source_import_override_and_terminal_replay_current_authority_without_old_cas",
        ]
    )


@override_settings(ALLOWED_HOSTS=["testserver"])
class NotificationPageBoundaryTests(TransactionTestCase):
    setUp = MasterTests.setUp

    def test_notification_and_group_pages_reject_oversized_before_query_and_preserve_normal(self):
        for route, query in (
            ("/api/v1/notifications", "inbox_snapshot"),
            ("/api/v1/notifications/groups", "groups.group_snapshot"),
        ):
            with self.subTest(route=route):
                patch_name = (
                    "notifications.api.inbox_snapshot"
                    if query == "inbox_snapshot"
                    else "notifications.groups.group_snapshot"
                )
                for value in ("9" * 400, "-1", "0", "x"):
                    with patch(
                        patch_name, side_effect=AssertionError("Invalid page reached query")
                    ):
                        response = self.client.get(route, {"page": value})
                    self.assertEqual(response.status_code, 400, response.content)
                    self.assertEqual(response.json()["code"], "validation_error")
                    self.assertNotIn(value, response.json()["message"])
                with patch(patch_name, side_effect=AssertionError("Duplicate reached query")):
                    self.assertEqual(self.client.get(route + "?page=1&page=2").status_code, 400)
                response = self.client.get(route, {"page": "1"})
                self.assertEqual(response.status_code, 200, response.content)
                self.assertEqual(response.json()["results"], [])
                response = self.client.get(route, {"page": "2"})
                self.assertEqual(response.status_code, 200, response.content)
                self.assertEqual(response.json()["results"], [])

    def test_normal_pages_keep_20_notices_and_group_counts(self):
        Notification.objects.bulk_create(
            [
                Notification(
                    owner=self.user,
                    event_id=uuid4(),
                    kind="profile.updated",
                    title="Static",
                    message="Static",
                )
                for _ in range(21)
            ]
        )
        for number, length in ((1, 20), (2, 1)):
            response = self.client.get("/api/v1/notifications", {"page": number})
            self.assertEqual(response.status_code, 200, response.content)
            self.assertEqual(response.json()["count"], 21)
            self.assertEqual(len(response.json()["results"]), length)
            self.assertEqual(response.json()["unread_count"], 21)
        response = self.client.get("/api/v1/notifications/groups", {"page": 1})
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["count"], 1)
        self.assertEqual(response.json()["results"][0]["count"], 21)
        response = self.client.get("/api/v1/notifications/groups", {"page": 2})
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["results"], [])


def page_boundary_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        ["tests.test_operations.NotificationPageBoundaryTests"]
    )


class PageParsingTests(SimpleTestCase):
    def test_decimal_bound_before_int_and_normal_shared_pagination(self):
        from unittest.mock import Mock

        from access.http_helpers import page
        from access.validation import MAX_PAGE_NUMBER, page_number

        with patch(
            "access.validation.int",
            create=True,
            side_effect=AssertionError("Unbounded int conversion"),
        ):
            with self.assertRaises(AccessError):
                page_number("9" * 400)
        for raw in ("0", "-1", "x", str(MAX_PAGE_NUMBER + 1)):
            with self.assertRaises(AccessError):
                page_number(raw)
        for raw in ("1", "2", str(MAX_PAGE_NUMBER)):
            self.assertEqual(page_number(raw), int(raw))
        queryset = Mock()
        queryset.count.side_effect = AssertionError("Invalid page reached ORM")
        for query in ("?page=" + "9" * 400, "?page=-1", "?page=1&page=2"):
            with self.assertRaises(AccessError):
                page(RequestFactory().get("/api/v1/users" + query), queryset, Mock())


@override_settings(ALLOWED_HOSTS=["testserver"], NOTIFICATIONS_SSE_ENABLED=True)
class StreamHttpBoundaryTests(TransactionTestCase):
    setUp = MasterTests.setUp

    def test_real_http_sse_frames_and_response_close_preserve_json_and_download(self):
        from notifications import streams

        before = streams._active
        session = LoginSession.objects.get(user=self.user)
        activity = session.activity_at
        response = self.client.get("/api/v1/notifications/events")
        try:
            self.assertEqual(response.status_code, 200)
            self.assertTrue(response.streaming)
            self.assertTrue(response["Content-Type"].startswith("text/event-stream"))
            self.assertEqual(response["Cache-Control"], "no-store")
            frame = next(iter(response.streaming_content))
            self.assertIn(b"event: inbox.changed\n", frame)
            payload = json.loads(frame.decode().split("data: ", 1)[1].strip())
            self.assertEqual(set(payload), {"cursor", "reset"})
            self.assertTrue(payload["reset"])
            self.assertIsNotNone(InboxState.objects.get(owner=self.user).stream_lease)
            second = self.client.get("/api/v1/notifications/events")
            self.assertEqual(second.status_code, 429)
            self.assertEqual(second.json()["code"], "rate_limited")
        finally:
            response.close()
        self.assertEqual(streams._active, before)
        self.assertIsNone(InboxState.objects.get(owner=self.user).stream_lease)
        unconsumed = self.client.get("/api/v1/notifications/events")
        self.assertEqual(unconsumed.status_code, 200)
        unconsumed.close()
        self.assertEqual(streams._active, before)
        self.assertIsNone(InboxState.objects.get(owner=self.user).stream_lease)
        session.refresh_from_db()
        self.assertEqual(session.activity_at, activity)
        ordinary = self.client.get("/api/v1/notifications/changes")
        self.assertEqual(ordinary.status_code, 200)
        self.assertFalse(ordinary.streaming)
        self.assertEqual(set(ordinary.json()), {"cursor", "changed", "reset"})
        download = self.client.get(self.prefix + "/export")
        self.assertEqual(download.status_code, 200, download.content)
        self.assertFalse(download.streaming)
        self.assertTrue(download.content.startswith(b"PK"))
