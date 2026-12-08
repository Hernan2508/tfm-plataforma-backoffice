"""Real HTTP and concurrent workload boundaries with exclusively synthetic data."""

import io
import zipfile
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from django.db import close_old_connections
from django.test import Client, TransactionTestCase, override_settings
from jsonschema import Draft202012Validator

from access.contracts import contract
from access.models import AuditEvent, Grant, LoginSession
from tests import test_workload_batches as fixtures
from workloads import batch_services
from workloads.models import WorkloadBatch


@override_settings(ALLOWED_HOSTS=["testserver"])
class WorkloadHttpAcceptance(TransactionTestCase):
    # Reuse the same synthetic arrangement; do not inherit or rerun its tests.
    setUp = fixtures.WorkloadBatchTests.setUp
    source = fixtures.WorkloadBatchTests.source

    def client_for_owner(self):
        client = Client(enforce_csrf_checks=True)
        client.force_login(self.user)
        LoginSession.objects.create(
            key=client.session.session_key,
            user=self.user,
            epoch=self.user.session_epoch,
        )
        self.assertEqual(client.get("/api/v1/auth/csrf").status_code, 200)
        return client

    def assert_schema(self, name, value):
        specification = contract()
        Draft202012Validator(
            {
                **specification["components"]["schemas"][name],
                "components": specification["components"],
            }
        ).validate(value)

    def test_real_http_snapshot_retry_and_downloads_match_without_private_metadata(self):
        client = self.client_for_owner()
        base = "/api/v1/workloads/batches"
        before = (WorkloadBatch.objects.count(), AuditEvent.objects.count())
        classified = client.get(f"/api/v1/workloads/pretemporal/{self.load_id}/classification")
        self.assertEqual(classified.status_code, 200, classified.content)
        self.assert_schema("WorkloadClassification", classified.json())
        self.assertEqual(before, (WorkloadBatch.objects.count(), AuditEvent.objects.count()))
        self.assertTrue(classified.json()["groups"])
        for group in classified.json()["groups"]:
            self.assertEqual(set(group), {"id", "name", "filename", "record_count"})
        for private_key in ("original_path", "archive", "positions", "values"):
            self.assertNotIn(f'"{private_key}"', classified.content.decode())
        payload = {"load_id": self.load_id, "source": classified.json()["source"]}
        csrf = client.cookies["tfm_csrftoken"].value
        created = client.post(base, payload, content_type="application/json", HTTP_X_CSRFTOKEN=csrf)
        self.assertEqual(created.status_code, 201, created.content)
        batch = created.json()["batch"]
        self.assert_schema("WorkloadBatch", batch)
        self.assertEqual(classified.json()["groups"], batch["groups"])
        retry = client.post(base, payload, content_type="application/json", HTTP_X_CSRFTOKEN=csrf)
        self.assertEqual(retry.status_code, 200, retry.content)
        self.assertTrue(retry.json()["reused"])
        self.assertEqual(retry.json()["batch"], batch)
        self.assertEqual(WorkloadBatch.objects.count(), 1)
        self.assertEqual(AuditEvent.objects.filter(action="workloads.generate").count(), 1)
        download = f"{base}/{batch['id']}/download"
        csv = client.get(download, {"group": batch["groups"][0]["id"]})
        archive = client.get(download)
        for response in (csv, archive):
            self.assertEqual(response.status_code, 200, response.content[:100])
            self.assertIn("no-store", response.headers["Cache-Control"])
            self.assertEqual(response.headers["X-Content-Type-Options"], "nosniff")
            self.assertTrue(response.headers["Content-Disposition"].startswith("attachment;"))
        self.assertTrue(csv.headers["Content-Type"].startswith("text/csv"))
        self.assertEqual(archive.headers["Content-Type"], "application/zip")
        with zipfile.ZipFile(io.BytesIO(archive.content)) as bundle:
            filename = batch["groups"][0]["filename"]
            self.assertEqual(bundle.namelist(), [filename])
            self.assertEqual(bundle.read(filename), csv.content)
        detail = client.get(f"{base}/{batch['id']}")
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.json(), batch)
        for private_key in ("original_path", "archive", "positions", "values"):
            self.assertNotIn(f'"{private_key}"', detail.content.decode())

    def test_two_concurrent_generations_create_one_immutable_snapshot(self):
        source = batch_services.classification(self.context, self.load_id)["source"]
        payload = {"load_id": self.load_id, "source": source}
        barrier = Barrier(2)

        def generate():
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                return batch_services.create(self.context, payload)
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(generate) for _ in range(2)]
            results = [future.result(timeout=30) for future in futures]
        self.assertEqual(len({result["batch"]["id"] for result in results}), 1)
        self.assertEqual(sorted(result["reused"] for result in results), [False, True])
        self.assertEqual(WorkloadBatch.objects.count(), 1)
        self.assertEqual(AuditEvent.objects.filter(action="workloads.generate").count(), 1)

    def test_http_download_rechecks_export_and_read_without_exposing_file(self):
        client = self.client_for_owner()
        source = batch_services.classification(self.context, self.load_id)["source"]
        batch = batch_services.create(self.context, {"load_id": self.load_id, "source": source})[
            "batch"
        ]
        base = f"/api/v1/workloads/batches/{batch['id']}"
        Grant.objects.filter(user=self.user, capability="masters.export").delete()
        detail = client.get(base)
        self.assertEqual(detail.status_code, 200, detail.content)
        self.assertFalse(detail.json()["download_allowed"])
        for params in ({}, {"group": batch["groups"][0]["id"]}):
            denied = client.get(base + "/download", params)
            self.assertIn(denied.status_code, (403, 404))
            self.assertNotIn("Content-Disposition", denied.headers)
            self.assertNotIn(b"SYN-1", denied.content)
        Grant.objects.filter(user=self.user, capability="masters.read").delete()
        self.assertEqual(client.get(base).status_code, 404)
        self.assertEqual(client.get("/api/v1/workloads/batches").json()["count"], 0)
