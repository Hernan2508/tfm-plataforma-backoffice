"""API106 job ownership/idempotency boundaries; isolated PG only after root signal.

No worker starts here. Terminal progress, artifact production, stream quotas and
crash recovery require separately selected tests against stable owner hooks.
"""

import uuid
from datetime import timedelta
from unittest.mock import patch

from access import clock
from access.models import Grant, LoginSession
from django.test import Client, TestCase
from master_acceptance_fixtures import MasterAcceptanceFixtureMixin

JOB_FIELDS = {
    "id",
    "kind",
    "status",
    "progress",
    "created_at",
    "updated_at",
    "cancel_requested",
    "result",
    "error",
}


class JobBoundaryAcceptance(MasterAcceptanceFixtureMixin, TestCase):
    def enqueue_export(self, draft, request_id=None, file_format="csv"):
        body = {
            "request_id": request_id or str(uuid.uuid4()),
            "kind": "export",
            "context": {
                "kind": "draft",
                "draft_id": draft["id"],
                "expected_revision": draft["revision"],
            },
            "format": file_format,
        }
        response = self.post(self.client_owner, self.route() + "/jobs", body)
        self.assertEqual(response.status_code, 202)
        self.assertEqual(set(response.json()), {"job"})
        self.assertEqual(set(response.json()["job"]), JOB_FIELDS)
        return response.json()["job"], body

    def test_same_request_returns_same_owned_job_but_payload_change_conflicts(self):
        draft = self.draft()
        job, body = self.enqueue_export(draft)
        repeated = self.post(self.client_owner, self.route() + "/jobs", body)
        self.assertEqual(repeated.status_code, 202)
        self.assertEqual(repeated.json()["job"]["id"], job["id"])
        changed = self.post(
            self.client_owner, self.route() + "/jobs", {**body, "format": "xlsx"}
        )
        self.assertEqual(changed.status_code, 409)
        current = self.get_json(self.draft_path(draft))
        self.assertEqual(current["revision"], draft["revision"])

    def test_foreign_unknown_and_revoked_authority_do_not_reveal_job_or_download(self):
        draft = self.draft()
        job, body = self.enqueue_export(draft)
        other = self.new_client(self.outsider)
        for identifier in (job["id"], str(uuid.uuid4())):
            with self.subTest(
                kind="existing" if identifier == job["id"] else "unknown"
            ):
                self.assertEqual(
                    other.get(f"/api/v1/jobs/{identifier}").status_code, 404
                )
                self.assertEqual(
                    other.get(f"/api/v1/jobs/{identifier}/download").status_code, 404
                )
                self.assertEqual(
                    self.post(other, f"/jobs/{identifier}/cancel", {}).status_code, 404
                )
        Grant.objects.filter(
            user=self.reader, resource=self.mu.resource, capability="masters.export"
        ).delete()
        self.assertEqual(
            self.client_owner.get(f"/api/v1/jobs/{job['id']}").status_code, 404
        )
        self.assertEqual(
            self.client_owner.get(f"/api/v1/jobs/{job['id']}/download").status_code, 404
        )
        self.assertEqual(
            self.post(self.client_owner, f"/jobs/{job['id']}/cancel", {}).status_code,
            404,
        )
        # An idempotent replay must reauthorize; it cannot return a cached receipt.
        self.assertIn(
            self.post(self.client_owner, self.route() + "/jobs", body).status_code,
            (403, 404),
        )

    def test_polling_is_passive_and_cancel_response_keeps_job_envelope(self):
        draft = self.draft()
        job, _ = self.enqueue_export(draft)
        session = LoginSession.objects.get(key=self.client_owner.session.session_key)
        original_activity = session.activity_at
        completed = []
        with patch(
            "access.clock.now", return_value=clock.now() + timedelta(seconds=30)
        ):
            for _ in range(3):
                response = self.client_owner.get(f"/api/v1/jobs/{job['id']}")
                self.assertEqual(response.status_code, 200)
                self.assertEqual(set(response.json()), {"job"})
                current = response.json()["job"]
                progress = current["progress"]
                self.assertEqual(set(progress), {"completed", "total", "phase"})
                self.assertIn(
                    progress["phase"],
                    {"queued", "preparing", "processing", "finalizing", "done"},
                )
                if progress["total"] is not None:
                    self.assertGreaterEqual(progress["total"], progress["completed"])
                completed.append(progress["completed"])
        self.assertEqual(completed, sorted(completed))
        session.refresh_from_db()
        self.assertEqual(session.activity_at, original_activity)
        denied = self.post(
            self.client_owner,
            f"/jobs/{job['id']}/cancel",
            {"owner_id": str(self.reader.pk)},
        )
        self.assertEqual(denied.status_code, 400)
        cancelled = self.post(self.client_owner, f"/jobs/{job['id']}/cancel", {})
        self.assertEqual(cancelled.status_code, 200)
        self.assertEqual(set(cancelled.json()), {"job"})
        state = cancelled.json()["job"]
        self.assertTrue(state["status"] == "cancelled" or state["cancel_requested"])


class ReadinessPublicShapeAcceptance(TestCase):
    def test_ready_is_root_public_minimal_and_not_a_v1_alias(self):
        response = Client().get("/ready")
        self.assertIn(response.status_code, (200, 503))
        self.assertEqual(set(response.json()), {"status"})
        self.assertEqual(
            response.json()["status"],
            "ready" if response.status_code == 200 else "not_ready",
        )
        self.assertIn("no-store", response.headers["Cache-Control"])
        self.assertEqual(response.headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(Client().get("/api/v1/ready").status_code, 404)
