"""Internal increment only: fair claims, rule provenance, resource thresholds and SQL baselines."""

import io
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

from django.db import DatabaseError, close_old_connections, connection, transaction
from django.db.migrations.executor import MigrationExecutor
from django.test import SimpleTestCase, TransactionTestCase, override_settings

from access import clock
from access.errors import AccessError
from access.models import Area, Grant, Membership, User
from maestras import draft_services
from maestras.models import Draft, QualityRuleSnapshot
from maestras.quality_rules import require_supported
from operations import services
from operations.health import operational_snapshot
from operations.models import JobOwnerTurn, JobScheduler, OperationJob
from operations.observability import measured
from operations.scheduling import MAX_TURN
from tests import test_maestras as fixtures


@override_settings(ALLOWED_HOSTS=["testserver"])
class FairSchedulingTests(TransactionTestCase):
    setUp = fixtures.MasterTests.setUp

    def queue(self, owner, number, *, created_at=None):
        return OperationJob.objects.create(
            owner=owner,
            master_id=self.master.pk,
            request_id=uuid4(),
            payload_hash="0" * 64,
            kind="export",
            actor_epoch=owner.session_epoch,
            context={
                "kind": "export",
                "context": {
                    "kind": "draft",
                    "draft_id": str(self.draft.pk),
                    "expected_revision": self.draft.revision,
                },
                "format": "xlsx",
            },
            created_at=created_at or clock.now() + timedelta(seconds=number),
        )

    def test_existing_queue_round_robin_fifo_and_new_arrival_joins_tail(self):
        other = User.objects.create_user("fair-b@tfm.test", scope=self.scope, status="active")
        arriving = User.objects.create_user("fair-c@tfm.test", scope=self.scope, status="active")
        a1 = self.queue(self.user, 1)
        a2 = self.queue(self.user, 2)
        self.queue(self.user, 3)
        b1 = self.queue(other, 4)
        self.queue(other, 5)
        self.assertEqual(services.claim().pk, a1.pk)
        c1 = self.queue(arriving, 6)
        self.assertEqual([services.claim().pk for _ in range(3)], [b1.pk, a2.pk, c1.pk])

    def test_parallel_workers_claim_distinct_owners_and_tokens(self):
        other = User.objects.create_user(
            "fair-parallel@tfm.test", scope=self.scope, status="active"
        )
        self.queue(self.user, 1)
        self.queue(other, 2)
        gate = Barrier(2)

        def claim():
            close_old_connections()
            try:
                gate.wait(timeout=5)
                job = services.claim()
                return job.owner_id, job.claim_token
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            result = list(pool.map(lambda _: claim(), range(2)))
        self.assertEqual(len({row[0] for row in result}), 2)
        self.assertEqual(len({row[1] for row in result}), 2)

    def test_counter_exhaustion_rolls_back_without_wrap_or_lost_job(self):
        job = self.queue(self.user, 1)
        JobScheduler.objects.create(pk=1, next_turn=MAX_TURN)
        with self.assertRaises(AccessError) as error:
            services.claim()
        self.assertEqual(error.exception.code, "service_unavailable")
        job.refresh_from_db()
        self.assertEqual(job.status, "queued")
        self.assertEqual(JobScheduler.objects.get().next_turn, MAX_TURN)
        self.assertFalse(JobOwnerTurn.objects.exists())

    def test_cancelled_idle_owner_cannot_reuse_old_priority_and_lease_is_fenced(self):
        payload = {
            "request_id": str(uuid4()),
            "kind": "export",
            "context": {
                "kind": "draft",
                "draft_id": str(self.draft.pk),
                "expected_revision": self.draft.revision,
            },
            "format": "xlsx",
        }
        job = services.enqueue(self.context, self.master.pk, payload)
        previous = JobOwnerTurn.objects.get(owner_id=self.user.pk).ready_turn
        services.cancel(self.context, job.pk)
        self.assertIsNone(JobOwnerTurn.objects.get(owner_id=self.user.pk).ready_turn)
        fresh = services.enqueue(
            self.context, self.master.pk, {**payload, "request_id": str(uuid4())}
        )
        self.assertGreater(JobOwnerTurn.objects.get(owner_id=self.user.pk).ready_turn, previous)
        stale = services.claim()
        OperationJob.objects.filter(pk=fresh.pk).update(
            lease_until=clock.now() - timedelta(seconds=1)
        )
        replacement = services.claim()
        self.assertNotEqual(stale.claim_token, replacement.claim_token)
        with self.assertRaises(services.Cancelled):
            services.progress(stale, 1, 1)
        fresh.refresh_from_db()
        self.assertEqual(fresh.claim_token, replacement.claim_token)

    def test_busy_owner_round_robin_covers_every_waiting_owner(self):
        owners = [self.user] + [
            User.objects.create_user(f"fair-{n}@tfm.test", scope=self.scope, status="active")
            for n in range(4)
        ]
        for n, owner in enumerate(owners):
            for k in range(2):
                self.queue(owner, n * 10 + k)
        first = [services.claim().owner_id for _ in range(5)]
        self.assertEqual(first, [owner.pk for owner in owners])
        self.assertEqual([services.claim().owner_id for _ in range(5)], first)

    def test_blocked_fifo_head_skips_owner_without_overtaking_its_rows(self):
        from threading import Event

        locked, release = Event(), Event()
        other = User.objects.create_user("fair-blocked@tfm.test", scope=self.scope, status="active")
        head = self.queue(self.user, 1)
        tail = self.queue(self.user, 2)
        available = self.queue(other, 3)

        def hold():
            close_old_connections()
            try:
                with transaction.atomic():
                    OperationJob.objects.select_for_update().get(pk=head.pk)
                    locked.set()
                    release.wait(5)
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(hold)
            self.assertTrue(locked.wait(3))
            try:
                self.assertEqual(services.claim().pk, available.pk)
                tail.refresh_from_db()
                self.assertEqual(tail.status, "queued")
            finally:
                release.set()
                future.result(timeout=3)
        self.assertEqual(services.claim().pk, head.pk)


@override_settings(ALLOWED_HOSTS=["testserver"])
class QualitySnapshotTests(TransactionTestCase):
    setUp = fixtures.MasterTests.setUp
    values = fixtures.MasterTests.values
    add_row = fixtures.MasterTests.add_row
    publish = fixtures.MasterTests.publish
    csv = fixtures.MasterTests.csv
    preview = fixtures.MasterTests.preview

    def test_snapshot_shared_with_import_and_publication_preserves_current_backs_semantics(self):
        snapshot = self.draft.quality_snapshot
        self.assertIsNotNone(snapshot)
        codes = {r["code"]: r["severity"] for r in snapshot.rules["rules"]}
        self.assertEqual(
            codes,
            {"duplicate_key": "error", "period_mismatch": "error", "required_field_blank": "error"},
        )
        preview = self.preview([["B1", "202610", ""]])
        self.assertEqual(preview.quality_snapshot_id, snapshot.pk)
        self.assertEqual(preview.summary["error_count"], 0)
        self.assertEqual(preview.summary["warning_count"], 0)
        self.assertEqual(snapshot.engine_version, 4)
        self.add_row()
        draft_services.validate_draft(
            self.context, self.master.pk, self.draft.pk, {"expected_revision": self.draft.revision}
        )
        published = self.publish()
        self.assertEqual(published.quality_snapshot_id, snapshot.pk)
        self.master.refresh_from_db()
        newer = draft_services.create_draft(
            self.context,
            self.master.pk,
            {
                "expected_revision": self.master.revision,
                "period": "2026-11",
                "base_version_id": str(published.pk),
            },
        )
        self.assertEqual(newer.quality_snapshot_id, snapshot.pk)
        self.assertEqual(QualityRuleSnapshot.objects.count(), 1)

    def test_database_rejects_snapshot_mutation_and_unknown_rules_fail_closed(self):
        snapshot = self.draft.quality_snapshot
        with self.assertRaises(DatabaseError), transaction.atomic():
            QualityRuleSnapshot.objects.filter(pk=snapshot.pk).update(engine_version=2)
        snapshot.refresh_from_db()
        self.assertEqual(snapshot.engine_version, 4)
        snapshot.rules = {**snapshot.rules, "expression": "SubMotivo => Motivo"}
        with self.assertRaises(AccessError):
            require_supported(snapshot, self.fields)
        self.assertEqual(QualityRuleSnapshot.objects.get(pk=snapshot.pk).engine_version, 4)

    def test_migration_preserves_legacy_values_without_claiming_new_validation(self):
        old = ("maestras", "0006_plural_responsibilities")
        new = ("maestras", "0007_qualityrulesnapshot_draft_quality_snapshot_and_more")
        executor = MigrationExecutor(connection)
        latest = executor.loader.graph.leaf_nodes()
        executor.migrate([old])
        try:
            old_draft = executor.loader.project_state([old]).apps.get_model("maestras", "Draft")
            before = old_draft.objects.values().get(pk=self.draft.pk)
            MigrationExecutor(connection).migrate([new])
            current = Draft.objects.values().get(pk=self.draft.pk)
            self.assertIsNone(current.pop("quality_snapshot_id"))
            self.assertEqual(before, current)
            self.assertEqual(QualityRuleSnapshot.objects.count(), 0)
        finally:
            MigrationExecutor(connection).migrate(latest)


class OperationalResourceTests(SimpleTestCase):
    def test_unavailable_resources_are_null_and_bounded_cgroup_values(self):
        from operations.resources import container_memory, resource_snapshot

        with patch("operations.resources.Path.open", side_effect=OSError("private path")):
            self.assertEqual(container_memory(), (None, None))
        with patch(
            "operations.resources.Path.open", side_effect=[io.StringIO("1000"), io.StringIO("700")]
        ):
            self.assertEqual(container_memory(), (700, 1000))
        with patch(
            "operations.resources.Path.open", side_effect=[io.StringIO("max"), io.StringIO("700")]
        ):
            self.assertEqual(container_memory(), (None, None))
        with (
            patch("operations.resources.shutil.disk_usage", side_effect=OSError("private path")),
            patch("operations.resources.container_memory", return_value=(None, None)),
        ):
            self.assertEqual(
                resource_snapshot(),
                {
                    "disk_free_bytes": None,
                    "disk_total_bytes": None,
                    "memory_used_bytes": None,
                    "memory_limit_bytes": None,
                },
            )

    def test_settings_thresholds_reject_invalid_values(self):
        from django.core.exceptions import ImproperlyConfigured

        from config.settings import operational_integer

        for value in ("-1", "NaN", "100000"):
            with patch.dict("os.environ", {"OPS_TEST_THRESHOLD": value}):
                with self.assertRaises(ImproperlyConfigured):
                    operational_integer("OPS_TEST_THRESHOLD", 60, 1, 1000)


@override_settings(ALLOWED_HOSTS=["testserver"])
class OperationalThresholdTests(TransactionTestCase):
    setUp = fixtures.MasterTests.setUp

    @override_settings(
        OPS_DISK_MIN_FREE_BYTES=100,
        OPS_MEMORY_MAX_PERCENT=80,
        OPS_WORKER_STALE_SECONDS=30,
        OPS_BACKLOG_SECONDS=10,
    )
    def test_configured_resource_pressure_is_local_not_api_readiness(self):
        deps = {"database": True, "limiter": True, "private_storage": True}
        resources = {
            "disk_free_bytes": 99,
            "disk_total_bytes": 1000,
            "memory_used_bytes": 80,
            "memory_limit_bytes": 100,
        }
        with (
            patch("operations.health.dependency_status", return_value=deps),
            patch("operations.resources.resource_snapshot", return_value=resources),
        ):
            result = operational_snapshot()
        self.assertTrue(result["ready"])
        self.assertIn("private_storage_low", result["alerts"])
        self.assertIn("worker_memory_high", result["alerts"])
        self.assertEqual(result["thresholds"]["worker_stale_seconds"], 30)
        resources = {key: None for key in resources}
        with (
            patch("operations.health.dependency_status", return_value=deps),
            patch("operations.resources.resource_snapshot", return_value=resources),
        ):
            result = operational_snapshot()
        self.assertNotIn("private_storage_low", result["alerts"])
        self.assertNotIn("worker_memory_high", result["alerts"])
        self.assertIsNone(result["resources"]["disk_free_bytes"])


@override_settings(ALLOWED_HOSTS=["testserver"])
class QueryBaselineTests(TransactionTestCase):
    setUp = fixtures.MasterTests.setUp
    values = fixtures.MasterTests.values
    add_row = fixtures.MasterTests.add_row
    publish = fixtures.MasterTests.publish

    def test_authorized_accounts_versions_facets_baselines_and_claim_comparison(self):
        area = Area.objects.create(scope=self.scope, code="MEASURE", name="Synthetic")
        Membership.objects.create(
            user=self.user, area=area, role="administrator", created_by=self.user
        )
        Grant.objects.create(
            user=self.user,
            scope=self.scope,
            capability="accounts.read",
            granted_by=self.user,
            reason="Synthetic",
        )
        self.add_row()
        draft_services.validate_draft(
            self.context, self.master.pk, self.draft.pk, {"expected_revision": self.draft.revision}
        )
        self.publish()
        routes = [
            ("accounts.list", "/api/v1/users", None),
            ("masters.versions.list", f"/api/v1/masters/{self.master.pk}/versions", None),
            (
                "masters.facets.read",
                self.prefix + "/column-values",
                {"expected_revision": self.draft.revision, "field_id": self.fields[2]["id"]},
            ),
        ]
        evidence = []
        for label, url, body in routes:
            with measured(label) as metrics:
                response = (
                    self.client.get(url)
                    if body is None
                    else self.client.post(
                        url,
                        json.dumps(body),
                        content_type="application/json",
                        HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
                    )
                )
            self.assertEqual(response.status_code, 200, response.content)
            evidence.append({"operation": label, **metrics})
        for index in range(3):
            OperationJob.objects.create(
                owner=self.user,
                master_id=self.master.pk,
                request_id=uuid4(),
                payload_hash="0" * 64,
                actor_epoch=self.user.session_epoch,
                kind="export",
            )
        # Execute the prior FIFO claim, including recovery and durable attempt state,
        # then restore this synthetic row so the fair claim sees the same queue.
        with measured("scheduler.claim") as before, transaction.atomic():
            OperationJob.objects.filter(status="running", lease_until__lte=clock.now()).update(
                status="queued", claim_token=None
            )
            baseline = (
                OperationJob.objects.select_for_update(skip_locked=True)
                .filter(status="queued")
                .order_by("created_at", "pk")
                .first()
            )
            baseline.status, baseline.phase, baseline.claim_token = "running", "preparing", uuid4()
            baseline.attempts += 1
            baseline.lease_until = clock.now() + timedelta(seconds=60)
            baseline.updated_at = clock.now()
            baseline.save(
                update_fields=[
                    "status",
                    "phase",
                    "claim_token",
                    "attempts",
                    "lease_until",
                    "updated_at",
                ]
            )
        OperationJob.objects.filter(pk=baseline.pk).update(
            status="queued", phase="queued", claim_token=None, attempts=0, lease_until=None
        )
        with measured("scheduler.claim") as after:
            claimed = services.claim()
        self.assertEqual(baseline.pk, claimed.pk)
        evidence.extend(
            [
                {"stage": "fifo-transaction-before", **before},
                {"stage": "fair-transaction-after", **after},
            ]
        )
        print("SYNTHETIC_QUERY_BASELINES " + json.dumps(evidence, sort_keys=True))


def internal_increment_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_internal_increment.FairSchedulingTests",
            "tests.test_internal_increment.QualitySnapshotTests",
            "tests.test_internal_increment.OperationalResourceTests",
            "tests.test_internal_increment.OperationalThresholdTests",
            "tests.test_internal_increment.QueryBaselineTests",
        ]
    )


def fair_delta_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_internal_increment.FairSchedulingTests",
            "tests.test_internal_increment.QueryBaselineTests",
            "tests.test_operations.OperationTests.test_import_upload_then_validate_only_staging",
        ]
    )
