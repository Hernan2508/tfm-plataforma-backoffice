"""HTTP/DTO privacy checks only; owner PG tests cover business rules/concurrency."""

import json
import uuid
from pathlib import Path

from access.models import Area, AuditEvent, Membership
from django.test import TestCase
from acceptance_fixtures import AcceptanceFixtureMixin


class ConfigurationPrivacyAcceptance(AcceptanceFixtureMixin, TestCase):
    def setUp(self):
        super().setUp()
        area = Area.objects.create(scope=self.scope, code="QA-" + uuid.uuid4().hex[:20], name="Área privada QA")
        for user, role in ((self.admin, "administrator"), (self.reader, "viewer")):
            Membership.objects.create(user=user, area=area, role=role, created_by=self.admin)
        self.schemas = json.loads(
            (Path(__file__).resolve().parents[2] / "contracts/access.openapi.json")
            .read_text(encoding="utf-8-sig")
        )["components"]["schemas"]
        self.own = self.new_client(self.reader)
        self.foreign = self.new_client(self.outsider)

    def get(self, client, path):
        response = client.get("/api/v1" + path)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers.get("Cache-Control"), "no-store")
        return response.json()

    def closed(self, body, schema):
        definition = self.schemas[schema]
        self.assertTrue(set(definition.get("required", [])) <= set(body))
        self.assertTrue(set(body) <= set(definition["properties"]))

    def test_contact_is_own_profile_only_not_administrative_user(self):
        values = {"phone": "+51 999 123 456", "extension": "QA-12", "job_title": "QA privado"}
        response = self.post(self.own, "/profile", values, method="patch")
        self.assertEqual(response.status_code, 200)
        profile = self.get(self.own, "/profile")
        self.closed(profile, "Profile")
        for field, value in values.items():
            self.assertEqual(profile[field], value)
        admin = self.new_client(self.admin)
        detail = self.get(admin, f"/users/{self.reader.pk}")
        self.closed(detail, "User")
        self.assertTrue(set(values).isdisjoint(detail))
        directory = self.get(admin, "/users?search=" + self.reader.email)
        self.assertTrue(any(item["id"] == str(self.reader.pk) for item in directory["results"]))
        for item in directory["results"]:
            self.assertTrue(set(values).isdisjoint(item))
        context = self.get(self.own, "/profile/work-context")
        self.closed(context, "ProfileWorkContext")
        self.assertEqual(context["user_id"], str(self.reader.pk))
        self.assertTrue(set(values).isdisjoint(context))

    def test_public_sessions_are_closed_dto_and_foreign_ids_are_not_operable(self):
        own = self.get(self.own, "/auth/sessions")
        foreign = self.get(self.foreign, "/auth/sessions")
        self.closed(own, "OwnSessionsPage")
        self.assertTrue(own["results"])
        for session in own["results"]:
            self.closed(session, "OwnSession")
            uuid.UUID(session["id"])
        self.assertTrue(set(item["id"] for item in own["results"]).isdisjoint(
            item["id"] for item in foreign["results"]
        ))
        foreign_id = next(item["id"] for item in foreign["results"] if item["is_current"])
        own_id = next(item["id"] for item in own["results"] if item["is_current"])
        denied = self.post(self.own, f"/auth/sessions/{foreign_id}", {
            "alias": "QA no debe aplicar", "expected_alias": None,
        }, method="patch")
        self.assertEqual(denied.status_code, 404)
        denied = self.post(self.own, "/auth/sessions/revoke-selected", {
            "session_ids": [own_id, foreign_id], "include_current": True, "confirm": True,
        })
        self.assertEqual(denied.status_code, 404)
        self.assertTrue(any(item["id"] == own_id and item["is_current"]
                            for item in self.get(self.own, "/auth/sessions")["results"]))
        self.assertTrue(any(item["id"] == foreign_id and item["is_current"]
                            for item in self.get(self.foreign, "/auth/sessions")["results"]))

    def test_own_history_without_audit_read_excludes_foreign_and_private_details(self):
        mine = AuditEvent.objects.create(
            actor=self.reader, account=self.reader, scope=self.scope,
            action="login", outcome="success", details={"private_qa": "NO_EXPONER"},
        )
        other = AuditEvent.objects.create(
            actor=self.outsider, account=self.outsider, scope=self.other,
            action="password.change", outcome="success",
        )
        history = self.get(self.own, "/auth/security-events")
        self.closed(history, "OwnSecurityEventsPage")
        self.assertIn(str(mine.pk), {item["id"] for item in history["results"]})
        self.assertNotIn(str(other.pk), {item["id"] for item in history["results"]})
        for event in history["results"]:
            self.closed(event, "OwnSecurityEvent")
            self.assertNotIn("details", event)
        anonymous = self.new_client()
        self.assertEqual(anonymous.get("/api/v1/auth/security-events").status_code, 403)
