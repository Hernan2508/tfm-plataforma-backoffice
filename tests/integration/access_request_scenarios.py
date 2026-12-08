"""Prepared HTTP boundaries for contract119; NOT executed before Root freeze.

Existing run-postgres.ps1 -TestLabel access_request_scenarios only. No new
runner, live accounts, login, quota patches, clock changes or mail transport.
The complete collection makes four submission/resend attempts, below the new
origin ceiling of five; CSRF rejection must precede admission side effects.
"""

import json
import uuid
from unittest.mock import patch

from access.access_request_models import (
    AccessRequest,
    AccessRequestArea,
    AccessRequestEmailSlot,
    AccessRequestMail,
    AccessRequestVerification,
)
from access.models import (
    Area,
    Grant,
    Link,
    LoginSession,
    MailDelivery,
    Membership,
    Scope,
    User,
)
from django.conf import settings
from django.test import Client, TestCase, override_settings


class PublicAccessRequestHTTP(TestCase):
    def setUp(self):
        super().setUp()
        if settings.ACCESS_MAIL_MODE != "capture":
            raise RuntimeError("Access-request QA requires capture; no SMTP/Gmail")
        self.smtp = patch("access.mail.send_mail")
        self.send_mail = self.smtp.start()
        self.addCleanup(self.smtp.stop)
        self.addCleanup(self.send_mail.assert_not_called)
        for code in ("COM", "STC"):
            scope = Scope.objects.create(name="QA access request " + uuid.uuid4().hex)
            Area.objects.create(code=code, name="Área sintética " + code, scope=scope)
        self.client = Client(enforce_csrf_checks=True)
        self.assertEqual(self.client.get("/api/v1/auth/csrf").status_code, 200)

    def body(self, email=None):
        return {
            "request_id": str(uuid.uuid4()),
            "first_name": "Solicitante",
            "last_name": "Sintético QA",
            "email": email or f"request-{uuid.uuid4().hex}@acceptance.test",
            "area_codes": ["COM", "STC"],
            "reason": "Motivo sintético reservado para el detalle administrativo",
        }

    def post(self, path, body, csrf=True):
        headers = (
            {"HTTP_X_CSRFTOKEN": self.client.cookies["tfm_csrftoken"].value}
            if csrf
            else {}
        )
        return self.client.post(
            "/api/v1" + path,
            json.dumps(body),
            content_type="application/json",
            **headers,
        )

    def account_state(self):
        # Full existing account/grant/link/session rows, not only counts.
        return {
            model._meta.label: list(model.objects.order_by("pk").values())
            for model in (User, Grant, Membership, Link, LoginSession, MailDelivery)
        }

    def request_state(self):
        return {
            model._meta.label: list(model.objects.order_by("pk").values())
            for model in (
                AccessRequest,
                AccessRequestArea,
                AccessRequestEmailSlot,
                AccessRequestVerification,
                AccessRequestMail,
            )
        }

    def test_public_options_have_only_configured_codes_and_names(self):
        before = self.account_state()
        response = self.client.get("/api/v1/auth/access-request-options")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(set(response.json()), {"areas"})
        areas = response.json()["areas"]
        self.assertEqual({area["code"] for area in areas}, {"COM", "STC"})
        for area in areas:
            self.assertEqual(set(area), {"code", "name"})
        self.assertEqual(before, self.account_state())

    def test_all_public_posts_reject_missing_csrf_without_account_effect(self):
        before = self.account_state()
        requests_before = self.request_state()
        for path, body in (
            ("/auth/access-requests", self.body()),
            ("/auth/access-requests/resend", {"email": "csrf@acceptance.test"}),
            ("/auth/access-requests/confirm", {"token": "invalid-" + "x" * 40}),
        ):
            with self.subTest(path=path):
                response = self.post(path, body, csrf=False)
                self.assertEqual(response.status_code, 403)
                self.assertEqual(response.json()["code"], "csrf_failed")
                self.assertEqual(before, self.account_state())
                self.assertEqual(requests_before, self.request_state())

    def test_uniform_existing_new_replay_and_resend_never_create_accounts(self):
        scope = Scope.objects.get(area__code="COM")
        existing = User.objects.create_user(
            email="existing-request@acceptance.test",
            password=None,
            display_name="Cuenta sintética existente",
            scope=scope,
            status="active",
        )
        before = self.account_state()
        new = self.body()
        responses = [self.post("/auth/access-requests", self.body(existing.email))]
        self.assertEqual(AccessRequest.objects.count(), 0)
        self.assertEqual(AccessRequestMail.objects.count(), 0)
        responses.append(self.post("/auth/access-requests", new))
        self.assertEqual(AccessRequest.objects.count(), 1)
        self.assertEqual(AccessRequestVerification.objects.count(), 1)
        self.assertEqual(AccessRequestMail.objects.count(), 1)
        request = AccessRequest.objects.get()
        self.assertEqual(request.status, "awaiting_verification")
        self.assertIsNone(request.approved_user_id)
        self.assertIsNone(request.verified_at)
        created_state = self.request_state()
        responses.append(self.post("/auth/access-requests", new))
        self.assertEqual(created_state, self.request_state())
        responses.append(
            self.post("/auth/access-requests/resend", {"email": new["email"]})
        )
        self.assertEqual(created_state, self.request_state())
        for response in responses:
            self.assertEqual(response.status_code, 202)
            self.assertEqual(response.json(), {"status": "accepted"})
            self.assertNotIn("Location", response.headers)
        self.assertEqual(before, self.account_state())
        self.assertNotIn("tfm_sessionid", self.client.cookies)

    def test_confirmation_get_and_invalid_post_cannot_create_session_or_account(self):
        before = self.account_state()
        requests_before = self.request_state()
        self.assertEqual(
            self.client.get("/api/v1/auth/access-requests/confirm").status_code, 405
        )
        response = self.post(
            "/auth/access-requests/confirm", {"token": "invalid-" + "x" * 40}
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["code"], "invalid_link")
        self.assertEqual(before, self.account_state())
        self.assertEqual(requests_before, self.request_state())
        self.assertNotIn("tfm_sessionid", self.client.cookies)

    def test_administrative_reads_require_session_without_pii(self):
        before = self.account_state()
        for path in (
            "/users/access-request-options",
            "/users/access-requests",
            "/users/access-requests/" + str(uuid.uuid4()),
        ):
            with self.subTest(path=path):
                response = self.client.get("/api/v1" + path)
                self.assertEqual(response.status_code, 403)
                self.assertEqual(response.json()["code"], "not_authenticated")
                self.assertNotIn("email", response.json())
                self.assertNotIn("results", response.json())
        self.assertEqual(before, self.account_state())


class AccessRequestCapacity(TestCase):
    """Service-level capacity ordering; no HTTP/quota or mail-worker claim."""

    def test_full_capacity_precedes_existing_account_duplicate_and_resend(self):
        from access.access_request_services import resend, submit
        from access.errors import AccessError

        if settings.ACCESS_MAIL_MODE != "capture":
            raise RuntimeError("Access-request QA requires capture; no SMTP/Gmail")
        scope = Scope.objects.create(name="QA capacity " + uuid.uuid4().hex)
        Area.objects.create(code="COM", name="COM sintético", scope=scope)
        existing = User.objects.create_user(
            email="capacity-existing@acceptance.test",
            password=None,
            display_name="Cuenta sintética",
            scope=scope,
            status="active",
        )
        identifier = uuid.uuid4()
        payload = {
            "first_name": "Solicitud",
            "last_name": "Sintética",
            "email": "capacity-new@acceptance.test",
            "area_codes": ["COM"],
            "reason": "Motivo sintético",
        }
        with patch("access.mail.send_mail") as smtp:
            submit(identifier, payload, uuid.uuid4())
            models = (
                User,
                Grant,
                Membership,
                Link,
                LoginSession,
                MailDelivery,
                AccessRequest,
                AccessRequestArea,
                AccessRequestEmailSlot,
                AccessRequestVerification,
                AccessRequestMail,
            )
            before = {
                m._meta.label: list(m.objects.order_by("pk").values()) for m in models
            }
            # Separate ceilings exercise both durable capacity dimensions. This
            # changes only this isolated test's setting, never Redis admission.
            for setting in (
                "ACCESS_REQUEST_UNVERIFIED_CAPACITY",
                "ACCESS_REQUEST_MAIL_CAPACITY",
            ):
                with override_settings(**{setting: 1}):
                    for label, action in (
                        (
                            "existing",
                            lambda: submit(
                                uuid.uuid4(),
                                {**payload, "email": existing.email},
                                uuid.uuid4(),
                            ),
                        ),
                        (
                            "duplicate",
                            lambda: submit(identifier, payload, uuid.uuid4()),
                        ),
                        (
                            "new",
                            lambda: submit(
                                uuid.uuid4(),
                                {**payload, "email": "another@acceptance.test"},
                                uuid.uuid4(),
                            ),
                        ),
                        (
                            "resend-existing",
                            lambda: resend(existing.email, uuid.uuid4()),
                        ),
                        (
                            "resend-pending",
                            lambda: resend(payload["email"], uuid.uuid4()),
                        ),
                    ):
                        with self.subTest(capacity=setting, branch=label):
                            with self.assertRaises(AccessError) as raised:
                                action()
                            self.assertEqual(
                                (raised.exception.status, raised.exception.code),
                                (503, "service_unavailable"),
                            )
                            self.assertEqual(
                                before,
                                {
                                    m._meta.label: list(
                                        m.objects.order_by("pk").values()
                                    )
                                    for m in models
                                },
                            )
            smtp.assert_not_called()
