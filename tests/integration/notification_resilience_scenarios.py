"""API106 notification deltas; prepare only until isolated PG is authorized.

Active-stream revocation, reconnect delivery and quota saturation additionally
need the owner's stable stream clock/cap hooks. Do not fake them with polling.
"""

import json
import uuid
from datetime import timedelta
from unittest.mock import patch

from acceptance_fixtures import AcceptanceFixtureMixin
from access import clock
from access.models import LoginSession
from django.test import TestCase
from notifications.models import Notification


class NotificationResilienceAcceptance(AcceptanceFixtureMixin, TestCase):
    def test_preferences_full_cas_and_read_only_flags(self):
        client = self.new_client(self.reader)
        initial = client.get("/api/v1/notifications/preferences")
        self.assertEqual(initial.status_code, 200)
        data = initial.json()
        self.assertEqual(
            set(data),
            {"revision", "preferences", "security_in_app", "operational_email"},
        )
        self.assertTrue(data["security_in_app"])
        self.assertFalse(data["operational_email"])
        values = {
            **data["preferences"],
            "grouping": not data["preferences"]["grouping"],
        }
        body = {"expected_revision": data["revision"], "preferences": values}
        changed = self.post(client, "/notifications/preferences", body, method="patch")
        self.assertEqual(changed.status_code, 200)
        self.assertGreater(changed.json()["revision"], data["revision"])
        self.assertEqual(
            self.post(
                client, "/notifications/preferences", body, method="patch"
            ).status_code,
            409,
        )
        latest = changed.json()["revision"]
        for extra in (
            {"security_in_app": False},
            {"operational_email": True},
            {"owner_id": str(self.outsider.pk)},
        ):
            with self.subTest(field=next(iter(extra))):
                rejected = self.post(
                    client,
                    "/notifications/preferences",
                    {"expected_revision": latest, "preferences": values, **extra},
                    method="patch",
                )
                self.assertEqual(rejected.status_code, 400)
        after = client.get("/api/v1/notifications/preferences").json()
        self.assertEqual(after["revision"], latest)

    def test_changes_cursor_is_owned_and_automatic_reads_do_not_extend_session(self):
        client = self.new_client(self.reader)
        first = client.get("/api/v1/notifications/changes")
        self.assertEqual(first.status_code, 200)
        self.assertEqual(set(first.json()), {"cursor", "changed", "reset"})
        cursor = first.json()["cursor"]
        session = LoginSession.objects.get(key=client.session.session_key)
        original_activity = session.activity_at
        with patch(
            "access.clock.now", return_value=clock.now() + timedelta(seconds=30)
        ):
            unchanged = client.get("/api/v1/notifications/changes", {"cursor": cursor})
        self.assertEqual(unchanged.status_code, 200)
        self.assertFalse(unchanged.json()["changed"])
        session.refresh_from_db()
        self.assertEqual(session.activity_at, original_activity)
        other = self.new_client(self.outsider)
        self.assertEqual(
            other.get("/api/v1/notifications/changes", {"cursor": cursor}).status_code,
            400,
        )
        session.revoked_at = clock.now()
        session.save(update_fields=["revoked_at"])
        self.assertEqual(client.get("/api/v1/notifications/changes").status_code, 403)
        stream = client.get("/api/v1/notifications/events")
        try:
            self.assertEqual(stream.status_code, 403)
        finally:
            stream.close()

    def test_page_overflow_and_repeated_parameters_never_become_sql_503(self):
        Notification.objects.create(
            owner=self.reader,
            event_id=uuid.uuid4(),
            kind="profile.updated",
            title="QA",
            message="Sintético",
            target_url="/profile",
        )
        client = self.new_client(self.reader)
        for path in ("/api/v1/notifications", "/api/v1/notifications/groups"):
            with self.subTest(route=path):
                extreme = client.get(path, {"page": "9" * 400})
                self.assertIn(extreme.status_code, (200, 400))
                if extreme.status_code == 200:
                    self.assertEqual(len(extreme.json()["results"]), 0)
                self.assertEqual(client.get(path + "?page=1&page=2").status_code, 400)
                self.assertEqual(
                    client.get(
                        path + "?read_status=all&read_status=unread"
                    ).status_code,
                    400,
                )

    def test_cursor_bounds_duplicates_and_conflicting_resume_sources(self):
        client = self.new_client(self.reader)
        for path in ("/api/v1/notifications/changes", "/api/v1/notifications/events"):
            for query in ("?cursor=x&cursor=y", "?cursor=" + "x" * 1025):
                with self.subTest(
                    route=path, case="duplicate" if "&" in query else "length"
                ):
                    response = client.get(path + query)
                    try:
                        self.assertEqual(response.status_code, 400)
                    finally:
                        response.close()
        response = client.get(
            "/api/v1/notifications/events?cursor=x", HTTP_LAST_EVENT_ID="y"
        )
        try:
            self.assertEqual(response.status_code, 400)
        finally:
            response.close()

    def test_preferences_duplicate_json_and_excessive_depth_are_controlled(self):
        client = self.new_client(self.reader)
        data = client.get("/api/v1/notifications/preferences").json()
        preferences = json.dumps(data["preferences"])
        raw_inputs = [
            '{"expected_revision":0,"expected_revision":0,"preferences":'
            + preferences
            + "}",
            '{"expected_revision":'
            + "[" * 512
            + "0"
            + "]" * 512
            + ',"preferences":'
            + preferences
            + "}",
        ]
        for index, raw in enumerate(raw_inputs):
            with self.subTest(case=index):
                response = client.patch(
                    "/api/v1/notifications/preferences",
                    data=raw,
                    content_type="application/json",
                    HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
                )
                self.assertEqual(response.status_code, 400)
