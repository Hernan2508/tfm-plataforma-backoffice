"""Contract119 host checks and isolated-PostgreSQL access-request scenarios.

Database classes are prepared for the approved isolated runner, never shared runtime.
"""

import json
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import redis
from django.db import IntegrityError, close_old_connections, connection, transaction
from django.test import (
    Client,
    RequestFactory,
    SimpleTestCase,
    TransactionTestCase,
    override_settings,
)
from jsonschema import Draft202012Validator, FormatChecker

from access import access_request_mail as request_mail
from access import access_request_services as services
from access import clock
from access.access_request_limits import public_limits
from access.access_request_rules import (
    ACCEPTED,
    email_input,
    fingerprint,
    seal,
    submission_input,
    text,
    unseal,
)
from access.authorization import ADMIN_CAPABILITIES
from access.context import OperationContext
from access.contracts import contract, operation_schema, validate_input
from access.errors import AccessError
from access.mail import deliver, payload_cipher, process_mail_once
from access.mail_attempts import claim_row, persist_outcome, send_envelope, settle_row
from access.mail_content import render_message
from access.models import (
    AccessRequest,
    AccessRequestEmailSlot,
    AccessRequestMail,
    Area,
    AuditEvent,
    Grant,
    Link,
    LoginSession,
    MailDelivery,
    Membership,
    Scope,
    User,
)
from notifications.models import Notification, NotificationOutbox
from notifications.outbox import bind_event, distribute_once
from notifications.queries import visible_for_actor
from notifications.services import mark_read


def private_input(email="request-person@tfm.test", codes=None):
    return {
        "request_id": str(uuid4()),
        "first_name": "Persona",
        "last_name": "Sintética",
        "email": email,
        "area_codes": codes or ["COM", "STC"],
        "reason": "Solicito acceso para trabajo sintético.\nSegunda línea.",
    }


def assert_schema(test, name, value):
    document = contract()
    schema = {"$ref": "#/components/schemas/" + name, "components": document["components"]}
    test.assertEqual(
        list(Draft202012Validator(schema, format_checker=FormatChecker()).iter_errors(value)), []
    )


class AccessRequestHostTests(SimpleTestCase):
    def setUp(self):
        self.factory = RequestFactory()

    def test_public_options_without_mapping_fail_closed(self):
        from access.access_request_api import public_options

        with (
            patch("access.access_request_api.configured_areas", return_value=[]),
            self.assertRaises(AccessError) as error,
        ):
            public_options(self.factory.get("/"), {}, None)
        self.assertEqual(error.exception.status, 503)

    def test_approval_allows_the_full_500_permission_wire_with_specific_byte_bound(self):
        self.assertEqual(
            operation_schema("approveAccessRequest")["x-max-request-body-bytes"], 131072
        )
        permissions = [
            {"capability": "masters.read", "resource_id": str(uuid4()), "delegable": False}
            for _ in range(500)
        ]
        body = {
            "request_id": str(uuid4()),
            "expected_revision": 2,
            "area_assignments": [
                {"area_id": str(uuid4()), "role": "viewer", "permissions": permissions}
            ],
        }
        encoded = json.dumps(body)
        self.assertGreater(len(encoded), 8192)
        self.assertLess(len(encoded), 128 * 1024)
        request = self.factory.post("/", encoded, content_type="application/json")
        self.assertEqual(validate_input(request, operation_schema("approveAccessRequest")), body)
        with self.assertRaises(AccessError):
            validate_input(
                self.factory.post(
                    "/", encoded + " " * (128 * 1024), content_type="application/json"
                ),
                operation_schema("approveAccessRequest"),
            )

    def test_uniform_receipt_is_exact_frozen_schema(self):
        self.assertEqual(ACCEPTED, {"status": "accepted"})
        assert_schema(self, "AcceptedPublicAccessRequest", ACCEPTED)

    def test_input_bounds_codes_and_normalization(self):
        value = private_input()
        value.update(email=" REQUEST-PERSON@TFM.TEST ", first_name=" Persona ")
        _, private = submission_input(value)
        self.assertEqual(private["email"], "request-person@tfm.test")
        self.assertEqual(private["first_name"], "Persona")
        self.assertIn("\n", private["reason"])
        for changes in (
            {"area_codes": ["COM", "COM"]},
            {"area_codes": ["OTHER"]},
            {"area_codes": []},
            {"first_name": "x" * 150},
            {"reason": "x" * 501},
            {"extra": "unexpected"},
            {"first_name": "A\nB"},
        ):
            with self.subTest(changes=changes), self.assertRaises(AccessError):
                submission_input({**private_input(), **changes})
        self.assertEqual(text("", required=False, multiline=True), "")
        self.assertEqual(email_input("ordinary@example.org"), "ordinary@example.org")

    def test_ciphertext_and_fingerprints_are_purpose_separated(self):
        private = private_input()
        encoded = seal("submission", private)
        self.assertNotIn(private["email"].encode(), encoded)
        self.assertEqual(unseal("submission", encoded), private)
        with self.assertRaises(ValueError):
            unseal("mail", encoded)
        self.assertNotEqual(fingerprint("email", "same"), fingerprint("token", "same"))

    def test_quotas_use_new_namespaces_uniform_global_and_private_email(self):
        request = self.factory.post("/", REMOTE_ADDR="192.0.2.1")
        client = Mock()
        client.eval.side_effect = [(1, 900), (1, 900), (4, 3600)]
        with patch("access.access_request_limits.redis.Redis.from_url", return_value=client):
            self.assertFalse(public_limits(request, email="private@tfm.test"))
        self.assertEqual(client.eval.call_count, 3)
        self.assertNotIn("private@tfm.test", str(client.eval.call_args_list))
        self.assertTrue(
            all(":access-request:" in call.args[2] for call in client.eval.call_args_list)
        )
        client.eval.side_effect = [(6, 123), (101, 90), (1, 3600)]
        with (
            patch("access.access_request_limits.redis.Redis.from_url", return_value=client),
            self.assertRaises(AccessError) as error,
        ):
            public_limits(request, email="private@tfm.test")
        self.assertEqual((error.exception.status, error.exception.retry), (429, 123))

    def test_dependency_failure_fails_closed_and_confirmation_has_own_quota(self):
        request = self.factory.post("/")
        with (
            patch(
                "access.access_request_limits.redis.Redis.from_url",
                side_effect=redis.ConnectionError,
            ),
            self.assertRaises(AccessError) as error,
        ):
            public_limits(request, email="private@tfm.test")
        self.assertEqual(error.exception.status, 503)
        client = Mock()
        client.eval.return_value = (21, 70)
        with (
            patch("access.access_request_limits.redis.Redis.from_url", return_value=client),
            self.assertRaises(AccessError) as error,
        ):
            public_limits(request, confirm=True)
        self.assertEqual(error.exception.status, 429)
        self.assertEqual(client.eval.call_count, 1)
        self.assertIn("confirm-origin", client.eval.call_args.args[2])

    def test_all_new_post_schemas_reject_duplicate_unknown_and_oversized_bodies(self):
        for operation in (
            "submitAccessRequest",
            "resendAccessRequestVerification",
            "confirmAccessRequestEmail",
            "approveAccessRequest",
            "rejectAccessRequest",
        ):
            for body in (
                '{"token":"a","token":"b"}',
                '{"unknown":1}',
                '{"padding":"' + "x" * 8192 + '"}',
            ):
                with self.subTest(operation=operation), self.assertRaises(AccessError):
                    validate_input(
                        self.factory.post("/", body, content_type="application/json"),
                        operation_schema(operation),
                    )

    def test_confirmation_url_is_fragment_and_html_identity_is_escaped(self):
        now = clock.now()
        message = render_message(
            "access_request_verify",
            "https://synthetic.invalid",
            "secret+token",
            now + timedelta(minutes=30),
            1800,
        )
        self.assertIn("/access-requests/confirm#token=secret%2Btoken", message["text"])
        self.assertNotIn("?token=", message["text"])
        legacy = render_message(
            "invitation",
            "https://synthetic.invalid",
            "token",
            now,
            1800,
            display_name="<b>Persona</b>",
        )
        approved = render_message(
            "invitation",
            "https://synthetic.invalid",
            "token",
            now,
            1800,
            access_request_approved=True,
        )
        self.assertNotIn("solicitud de acceso fue aprobada", legacy["text"])
        self.assertIn("solicitud de acceso fue aprobada", approved["text"])
        self.assertEqual(legacy["subject"], approved["subject"])
        self.assertIn("&lt;b&gt;Persona&lt;/b&gt;", legacy["html"])

    def test_shared_attempt_helper_preserves_fifth_attempt_terminal_and_unknown_outcome(self):
        item = SimpleNamespace(
            attempts=5, save=Mock(), encrypted_payload=b"private", accepted_at=None
        )
        persist_outcome(item, "retry", "smtp_unavailable")
        self.assertEqual(item.status, "failed")
        gmail, capture = Mock(side_effect=RuntimeError("private")), Mock()
        self.assertEqual(
            send_envelope({}, "gmail", gmail, capture), ("uncertain", "worker_outcome_unknown")
        )
        capture.assert_not_called()
        persist_outcome(item, "sent")
        self.assertEqual(item.encrypted_payload, b"")

    def test_maildelivery_still_requires_user_and_new_mail_has_no_user_field(self):
        self.assertFalse(MailDelivery._meta.get_field("user").null)
        self.assertNotIn("user", {field.name for field in AccessRequestMail._meta.fields})
        self.assertTrue(NotificationOutbox._meta.get_field("actor").null)
        self.assertIn(
            "outbox_actor_kind_typed",
            {constraint.name for constraint in NotificationOutbox._meta.constraints},
        )

    def test_legacy_worker_path_remains_available_with_empty_verification_queue(self):
        with (
            patch("access.access_request_mail.process_once", return_value=False),
            patch("access.mail.process_recovery_once", return_value=False),
            patch("access.mail.claim_delivery", return_value=({"transport": "capture"}, True)),
            patch("access.mail.snapshot_claim", return_value={"text": "synthetic"}),
            patch("access.mail.send_capture", return_value=("captured", "")) as capture,
            patch("access.mail.finish_claim") as finish,
        ):
            self.assertTrue(process_mail_once())
            capture.assert_called_once()
            finish.assert_called_once_with({"transport": "capture"}, "captured", "")


@override_settings(ALLOWED_HOSTS=["testserver"], ACCESS_MAIL_MODE="capture")
class AccessRequestFlowTests(TransactionTestCase):
    def test_age_and_order_filter_authorized_rows_before_count(self):
        old = self.verify(self.submit("older@tfm.test", ["COM"]))
        self.verify(self.submit("fresh@tfm.test", ["COM"]))
        hidden = self.verify(self.submit("hidden@tfm.test", ["STC"]))
        AccessRequest.objects.filter(pk__in=[old.pk, hidden.pk]).update(
            created_at=clock.now() - timedelta(days=10)
        )
        Grant.objects.filter(user=self.actor, scope=self.areas[1].scope).update(
            revoked_at=clock.now()
        )
        response = self.client.get("/api/v1/users/access-requests?age=7&order=oldest&status=all")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["count"], 1)
        self.assertEqual(response.json()["results"][0]["id"], str(old.pk))
        for query in ("age=1", "order=sql", "age=7&age=30"):
            self.assertEqual(
                self.client.get("/api/v1/users/access-requests?" + query).status_code, 400
            )

    def setUp(self):
        self.areas = [
            Area.objects.create(
                code=code,
                name=code,
                scope=Scope.objects.create(name="synthetic-access-request-" + code),
            )
            for code in ("COM", "STC", "OTHER")
        ]
        self.actor = User.objects.create_user(
            "request-admin@tfm.test",
            scope=self.areas[0].scope,
            display_name="Admin sintético",
            status="active",
        )
        for area in self.areas[:2]:
            Membership.objects.create(
                user=self.actor, area=area, role="administrator", created_by=self.actor
            )
            for capability in ADMIN_CAPABILITIES:
                Grant.objects.create(
                    user=self.actor,
                    scope=area.scope,
                    capability=capability,
                    delegable=True,
                    granted_by=self.actor,
                    reason="Synthetic authority",
                )
        self.context = OperationContext(self.actor.pk, 0, uuid4())
        self.client = Client(enforce_csrf_checks=True)
        self.client.force_login(self.actor)
        LoginSession.objects.create(key=self.client.session.session_key, user=self.actor, epoch=0)
        self.csrf = self.client.get("/api/v1/auth/csrf").json()["csrf_token"]

    def post(self, path, body, client=None, csrf=None):
        return (client or self.client).post(
            "/api/v1" + path,
            json.dumps(body),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=csrf or self.csrf,
        )

    def submit(self, email="request-person@tfm.test", codes=None):
        submission_id, private = submission_input(private_input(email, codes))
        services.submit(submission_id, private, uuid4())
        return AccessRequest.objects.get(submission_id=submission_id)

    def token(self, item):
        mail = (
            AccessRequestMail.objects.filter(verification__request=item)
            .order_by("-verification__generation")
            .first()
        )
        envelope = unseal("mail", mail.encrypted_payload)
        url = next(line for line in envelope["text"].splitlines() if "#token=" in line)
        return parse_qs(urlsplit(url).fragment)["token"][0]

    def verify(self, item):
        services.confirm(self.token(item))
        item.refresh_from_db()
        return item

    def decision(self, item, areas=None):
        return {
            "request_id": str(uuid4()),
            "expected_revision": item.revision,
            "area_assignments": [
                {"area_id": str(area.pk), "role": "viewer", "permissions": []}
                for area in (areas or self.areas[:1])
            ],
        }

    def test_public_flow_has_no_identity_grants_or_notice_before_verification(self):
        before = (User.objects.count(), Membership.objects.count(), Grant.objects.count())
        item = self.submit()
        token = self.token(item)
        self.assertEqual(
            (User.objects.count(), Membership.objects.count(), Grant.objects.count()), before
        )
        self.assertFalse(NotificationOutbox.objects.exists())
        self.assertFalse(Notification.objects.exists())
        self.assertNotIn(b"request-person", bytes(item.encrypted_payload))
        self.assertNotEqual(item.verifications.get().digest, token)
        response = self.client.get("/api/v1/auth/access-requests/confirm", {"token": token})
        self.assertEqual(response.status_code, 405)
        item.refresh_from_db()
        self.assertEqual(item.status, "awaiting_verification")
        self.verify(item)
        self.assertEqual(item.status, "pending_review")
        self.assertEqual(
            (User.objects.count(), Membership.objects.count(), Grant.objects.count()), before
        )
        self.assertIsNone(NotificationOutbox.objects.get(kind="access_request.received").actor_id)
        with self.assertRaises(AccessError) as error:
            services.confirm(token)
        self.assertEqual(error.exception.code, "invalid_link")

    def test_public_receipts_existing_unknown_and_dedupe_are_uniform_and_csrf_closed(self):
        anonymous = Client(enforce_csrf_checks=True)
        csrf = anonymous.get("/api/v1/auth/csrf").json()["csrf_token"]
        with patch("access.access_request_api.public_limits", return_value=True):
            for email in (self.actor.email, "request-person@tfm.test", "request-person@tfm.test"):
                response = self.post("/auth/access-requests", private_input(email), anonymous, csrf)
                self.assertEqual(response.status_code, 202)
                self.assertEqual(response.json(), ACCEPTED)
        self.assertEqual(AccessRequest.objects.count(), 1)
        self.assertEqual(AccessRequestMail.objects.count(), 1)
        response = anonymous.post(
            "/api/v1/auth/access-requests",
            json.dumps(private_input()),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(AccessRequest.objects.count(), 1)

    def test_expired_token_resend_within_window_and_new_submission_after_window(self):
        item = self.submit()
        old = self.token(item)
        with patch("access.clock.now", return_value=clock.now() + timedelta(minutes=31)):
            with self.assertRaises(AccessError):
                services.confirm(old)
            services.resend("request-person@tfm.test", uuid4())
            fresh = self.token(item)
            self.assertNotEqual(fresh, old)
            with self.assertRaises(AccessError):
                services.confirm(old)
            services.confirm(fresh)
        item.refresh_from_db()
        self.assertEqual(item.status, "pending_review")
        other = self.submit("expired-request@tfm.test")
        with patch("access.clock.now", return_value=clock.now() + timedelta(hours=25)):
            count = AccessRequestMail.objects.count()
            services.resend("expired-request@tfm.test", uuid4())
            self.assertEqual(AccessRequestMail.objects.count(), count)
            new = self.submit("expired-request@tfm.test")
            self.assertNotEqual(new.pk, other.pk)
        other.refresh_from_db()
        self.assertEqual(other.status, "expired")

    def test_verified_payload_is_not_replaced_or_revoked_by_submit_or_resend(self):
        item = self.verify(self.submit())
        private = bytes(item.encrypted_payload)
        with patch("access.clock.now", return_value=clock.now() + timedelta(minutes=2)):
            data = private_input()
            data.update(first_name="Otra", reason="No reemplazar", area_codes=["COM"])
            submission_id, payload = submission_input(data)
            services.submit(submission_id, payload, uuid4())
            services.resend(payload["email"], uuid4())
        item.refresh_from_db()
        self.assertEqual(bytes(item.encrypted_payload), private)
        self.assertEqual(item.status, "pending_review")
        self.assertEqual(AccessRequestMail.objects.count(), 1)
        self.assertIsNone(item.verifications.get().revoked_at)

    def test_visibility_is_all_original_areas_before_count_and_detail_and_supervisor_denied(self):
        both = self.verify(self.submit())
        only_com = self.verify(self.submit("only-com@tfm.test", ["COM"]))
        Grant.objects.filter(
            user=self.actor, scope=self.areas[1].scope, capability="accounts.read"
        ).update(revoked_at=clock.now())
        response = self.client.get("/api/v1/users/access-requests")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["count"], 1)
        self.assertEqual(response.json()["results"][0]["id"], str(only_com.pk))
        self.assertEqual(
            self.client.get(f"/api/v1/users/access-requests/{both.pk}").status_code, 404
        )
        with self.assertRaises(AccessError):
            services.decide(self.context, both.pk, self.decision(both), approve=True)
        Membership.objects.filter(user=self.actor, area=self.areas[0]).update(role="supervisor")
        options = self.client.get("/api/v1/users/access-request-options")
        self.assertEqual(options.json(), {"can_review_access_requests": False})
        self.assertEqual(self.client.get("/api/v1/users/access-requests").status_code, 403)

    def test_approve_subset_idempotent_no_implicit_grants_and_current_detail_schema(self):
        item = self.verify(self.submit())
        data = self.decision(item)
        result = services.decide(self.context, item.pk, data, approve=True)
        self.assertEqual(result, services.decide(self.context, item.pk, data, approve=True))
        assert_schema(self, "AccessRequestDecisionResult", result)
        account = User.objects.get(pk=result["approved_user_id"])
        self.assertEqual(account.status, "pending")
        self.assertFalse(Grant.objects.filter(user=account).exists())
        self.assertEqual(
            list(Membership.objects.filter(user=account).values_list("area_id", flat=True)),
            [self.areas[0].pk],
        )
        self.assertEqual(MailDelivery.objects.filter(user=account).count(), 1)
        envelope = json.loads(
            payload_cipher().decrypt(
                bytes(MailDelivery.objects.get(user=account).encrypted_payload)
            )
        )
        self.assertIn("solicitud de acceso fue aprobada", envelope["text"])
        self.assertEqual(Link.objects.filter(user=account).count(), 1)
        response = self.client.get(f"/api/v1/users/access-requests/{item.pk}")
        self.assertEqual(response.status_code, 200)
        assert_schema(self, "AdministrativeAccessRequest", response.json())
        self.assertEqual(len(response.json()["requested_areas"]), 2)
        self.assertEqual(len(response.json()["approved_areas"]), 1)
        with self.assertRaises(AccessError) as error:
            services.decide(self.context, item.pk, {**data, "reason": "distinta"}, approve=True)
        self.assertEqual(error.exception.status, 409)
        Grant.objects.filter(
            user=self.actor, scope=self.areas[1].scope, capability="accounts.read"
        ).update(revoked_at=clock.now())
        with self.assertRaises(AccessError):
            services.decide(self.context, item.pk, data, approve=True)

    def test_approval_foreign_area_revision_and_direct_invitation_conflicts_are_atomic(self):
        item = self.verify(self.submit())
        for data in (
            self.decision(item, self.areas[2:]),
            {**self.decision(item), "expected_revision": 1},
        ):
            with self.assertRaises(AccessError):
                services.decide(self.context, item.pk, data, approve=True)
        User.objects.create_user(
            "request-person@tfm.test", scope=self.areas[0].scope, display_name="Direct synthetic"
        )
        with self.assertRaises(AccessError) as error:
            services.decide(self.context, item.pk, self.decision(item), approve=True)
        self.assertEqual(error.exception.status, 409)
        item.refresh_from_db()
        self.assertEqual(item.status, "pending_review")
        self.assertFalse(MailDelivery.objects.exists())
        self.assertFalse(item.requested_area_rows.filter(approved=True).exists())

    def test_failed_invitation_rolls_back_approval_account_and_memberships(self):
        item = self.verify(self.submit())
        before = (User.objects.count(), Membership.objects.count())
        with (
            patch(
                "access.access_request_services.deliver",
                side_effect=RuntimeError("synthetic failure"),
            ),
            self.assertRaises(RuntimeError),
        ):
            services.decide(self.context, item.pk, self.decision(item), approve=True)
        item.refresh_from_db()
        self.assertEqual(item.status, "pending_review")
        self.assertEqual((User.objects.count(), Membership.objects.count()), before)
        self.assertFalse(Link.objects.exists())
        self.assertFalse(item.requested_area_rows.filter(approved=True).exists())

    def test_reject_optional_reason_no_account_and_later_new_request_preserves_history(self):
        item = self.verify(self.submit())
        data = {
            "request_id": str(uuid4()),
            "expected_revision": item.revision,
            "reason": "Decisión privada\nsegunda línea",
        }
        result = services.decide(self.context, item.pk, data, approve=False)
        self.assertEqual(result, services.decide(self.context, item.pk, data, approve=False))
        self.assertIsNone(result["approved_user_id"])
        self.assertEqual(result["approved_area_ids"], [])
        self.assertFalse(MailDelivery.objects.exists())
        with patch("access.clock.now", return_value=clock.now() + timedelta(minutes=2)):
            newer = self.submit()
        self.assertNotEqual(item.pk, newer.pk)
        item.refresh_from_db()
        self.assertEqual(item.status, "rejected")
        self.assertNotIn("Decisión privada", str(list(AuditEvent.objects.values())))

    def test_notice_dedup_no_pii_public_uuid_and_revocation_hides_mark_and_groups(self):
        item = self.verify(self.submit())
        self.assertTrue(distribute_once())
        self.assertFalse(distribute_once())
        notice = Notification.objects.get(kind="access_request.received")
        self.assertEqual(notice.owner_id, self.actor.pk)
        self.assertEqual(notice.access_request_id, item.pk)
        self.assertIsNone(notice.resource_id)
        response = self.client.get("/api/v1/notifications")
        self.assertEqual(response.status_code, 200)
        body = response.content.decode()
        for private in (str(item.pk), "request-person@tfm.test", "Persona", "Solicito acceso"):
            self.assertNotIn(private, body)
        self.assertIn("/users?tab=access-requests", body)
        Grant.objects.filter(
            user=self.actor, scope=self.areas[1].scope, capability="accounts.create"
        ).update(revoked_at=clock.now())
        self.assertFalse(visible_for_actor(self.actor).filter(pk=notice.pk).exists())
        with self.assertRaises(AccessError):
            mark_read(self.context, notice.pk)
        groups = self.client.get("/api/v1/notifications/groups")
        self.assertEqual(groups.status_code, 200)
        self.assertEqual(groups.json()["count"], 0)
        self.assertTrue(Notification.objects.filter(pk=notice.pk).exists())

    def test_distributor_rechecks_recipients_and_nullable_actor_is_strictly_typed(self):
        item = self.verify(self.submit())
        Grant.objects.filter(
            user=self.actor, scope=self.areas[1].scope, capability="accounts.create"
        ).update(revoked_at=clock.now())
        distribute_once()
        self.assertFalse(Notification.objects.exists())
        with transaction.atomic(), self.assertRaises(RuntimeError):
            bind_event(None, uuid4(), "profile.updated", {})
        self.assertEqual(
            NotificationOutbox.objects.get(event_id=item.notice_event_id).status, "dispatched"
        )

    def test_capture_worker_smtp_outside_transaction_and_cas_uncertain_no_replay(self):
        item = self.submit()
        calls = []

        def capture(envelope):
            self.assertFalse(connection.in_atomic_block)
            calls.append(envelope["recipient"])
            return "captured", ""

        with patch("access.access_request_mail.send_capture", side_effect=capture):
            self.assertTrue(request_mail.process_once())
        self.assertEqual(calls, ["request-person@tfm.test"])
        mail = AccessRequestMail.objects.get(verification__request=item)
        self.assertEqual(mail.status, "captured")
        self.assertEqual(bytes(mail.encrypted_payload), b"")
        other = self.submit("uncertain-request@tfm.test")
        with patch(
            "access.access_request_mail.send_capture", side_effect=TimeoutError("private")
        ) as sender:
            request_mail.process_once()
            request_mail.process_once()
            self.assertEqual(sender.call_count, 1)
        self.assertEqual(
            AccessRequestMail.objects.get(verification__request=other).status, "uncertain"
        )
        audit = AuditEvent.objects.filter(action="mail.access_request_verify").first()
        self.assertIsNone(audit.actor_id)
        self.assertIsNone(audit.account_id)

    def test_worker_blocks_superseded_or_verified_envelope_and_never_uses_gmail_for_test(self):
        item = self.submit()
        self.verify(item)
        with (
            patch("access.access_request_mail.send_capture") as capture,
            patch("access.access_request_mail.send_gmail") as gmail,
        ):
            request_mail.process_once()
            capture.assert_not_called()
            gmail.assert_not_called()
        mail = AccessRequestMail.objects.get(verification__request=item)
        self.assertEqual((mail.status, mail.error_code), ("blocked", "link_invalidated"))

    def test_finite_capacity_is_uniform_before_existing_account_suppression(self):
        self.submit()
        with override_settings(ACCESS_REQUEST_UNVERIFIED_CAPACITY=1):
            for email in (self.actor.email, "unknown-capacity@tfm.test"):
                submission_id, private = submission_input(private_input(email))
                with self.assertRaises(AccessError) as error:
                    services.submit(submission_id, private, uuid4())
                self.assertEqual(error.exception.status, 503)

    def test_public_options_are_configured_codes_only_and_pending_unverified_never_listed(self):
        self.submit()
        response = self.client.get("/api/v1/auth/access-request-options")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {"areas": [{"code": "COM", "name": "COM"}, {"code": "STC", "name": "STC"}]},
        )
        response = self.client.get("/api/v1/users/access-requests", {"status": "all"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["count"], 0)

    def test_nullable_outbox_actor_and_request_notice_target_have_database_guards(self):
        item = self.verify(self.submit())
        with self.assertRaises(IntegrityError), transaction.atomic():
            NotificationOutbox.objects.create(
                event_id=uuid4(), actor=None, kind="inbox.changed", fingerprint="0" * 64
            )
        with self.assertRaises(IntegrityError), transaction.atomic():
            NotificationOutbox.objects.create(
                event_id=uuid4(),
                actor=self.actor,
                kind="access_request.received",
                fingerprint="0" * 64,
            )
        with self.assertRaises(IntegrityError), transaction.atomic():
            Notification.objects.create(
                event_id=uuid4(),
                owner=self.actor,
                kind="access_request.received",
                title="Synthetic",
                message="Synthetic",
                access_request=item,
                resource_id=uuid4(),
            )

    def test_mail_fifth_retry_terminal_stranded_uncertain_and_stale_finish_cas(self):
        item = self.submit()
        mail = AccessRequestMail.objects.get(verification__request=item)
        AccessRequestMail.objects.filter(pk=mail.pk).update(attempts=4)
        with patch(
            "access.access_request_mail.send_capture", return_value=("retry", "smtp_unavailable")
        ):
            request_mail.process_once()
        mail.refresh_from_db()
        self.assertEqual((mail.status, mail.attempts), ("failed", 5))
        other = self.submit("stranded-request@tfm.test")
        stranded = AccessRequestMail.objects.get(verification__request=other)
        AccessRequestMail.objects.filter(pk=stranded.pk).update(
            status="sending", attempts=1, attempt_started_at=clock.now() - timedelta(minutes=6)
        )
        with patch("access.access_request_mail.send_capture") as capture:
            request_mail.process_once()
            capture.assert_not_called()
        stranded.refresh_from_db()
        self.assertEqual(stranded.status, "uncertain")
        last = self.submit("cas-request@tfm.test")
        claim, processed = claim_row(AccessRequestMail, request_mail.finish)
        self.assertTrue(processed)
        self.assertEqual(claim["pk"], AccessRequestMail.objects.get(verification__request=last).pk)
        AccessRequestMail.objects.filter(pk=claim["pk"]).update(status="uncertain")
        self.assertFalse(settle_row(AccessRequestMail, request_mail.finish, claim, "captured"))

    def test_catalog_and_delegation_errors_cannot_create_partial_account(self):
        item = self.verify(self.submit())
        data = self.decision(item)
        data["area_assignments"][0]["permissions"] = [
            {"capability": "masters.read", "resource_id": str(uuid4()), "delegable": False}
        ]
        with self.assertRaises(AccessError):
            services.decide(self.context, item.pk, data, approve=True)
        data = self.decision(item)
        data["area_assignments"][0]["permissions"] = [
            {"capability": "accounts.read", "resource_id": None, "delegable": False}
        ]
        Grant.objects.filter(
            user=self.actor, scope=self.areas[0].scope, capability="accounts.read"
        ).update(delegable=False)
        with self.assertRaises(AccessError):
            services.decide(self.context, item.pk, data, approve=True)
        self.assertEqual(User.objects.count(), 1)
        self.assertFalse(MailDelivery.objects.exists())
        item.refresh_from_db()
        self.assertEqual(item.status, "pending_review")


def access_request_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        ["tests.test_access_requests.AccessRequestFlowTests"]
    )


class AccessRequestRaceTests(AccessRequestFlowTests):
    """Only the named races are selected; inherited flow tests are not duplicated."""

    def race(self, *actions):
        barrier = Barrier(len(actions))

        def run(action):
            close_old_connections()
            try:
                barrier.wait(timeout=5)
                return action()
            except AccessError as error:
                return error.code
            except IntegrityError:
                return "conflict"
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=len(actions)) as executor:
            return list(executor.map(run, actions))

    def test_two_submissions_same_email_cannot_duplicate_request_or_mail(self):
        inputs = [submission_input(private_input()) for _ in range(2)]
        self.race(
            *[lambda pair=pair: services.submit(pair[0], pair[1], uuid4()) for pair in inputs]
        )
        self.assertEqual(AccessRequest.objects.count(), 1)
        self.assertEqual(AccessRequestMail.objects.count(), 1)
        self.assertEqual(AccessRequestEmailSlot.objects.count(), 1)
        self.assertEqual(User.objects.count(), 1)

    def test_simultaneous_approve_reject_has_one_atomic_winner(self):
        item = self.verify(self.submit())
        approval = self.decision(item)
        rejection = {"request_id": str(uuid4()), "expected_revision": item.revision}
        outcomes = self.race(
            lambda: services.decide(self.context, item.pk, approval, approve=True),
            lambda: services.decide(self.context, item.pk, rejection, approve=False),
        )
        self.assertEqual(sum(isinstance(outcome, dict) for outcome in outcomes), 1)
        self.assertIn("conflict", outcomes)
        item.refresh_from_db()
        self.assertEqual(item.revision, 3)
        self.assertEqual(User.objects.count(), 2 if item.status == "approved" else 1)
        self.assertEqual(MailDelivery.objects.count(), 1 if item.status == "approved" else 0)

    def test_simultaneous_confirm_resend_cannot_verify_a_superseded_generation(self):
        item = self.submit()
        token = self.token(item)
        now = clock.now() + timedelta(minutes=2)
        with patch("access.clock.now", return_value=now):
            self.race(
                lambda: services.confirm(token),
                lambda: services.resend("request-person@tfm.test", uuid4()),
            )
        item.refresh_from_db()
        self.assertIn(item.status, ("pending_review", "awaiting_verification"))
        if item.status == "pending_review":
            self.assertEqual(item.verifications.filter(consumed_at__isnull=False).count(), 1)
            self.assertEqual(
                NotificationOutbox.objects.filter(kind="access_request.received").count(), 1
            )
        else:
            self.assertEqual(item.verifications.count(), 2)
            self.assertFalse(item.verifications.filter(consumed_at__isnull=False).exists())
            self.assertFalse(NotificationOutbox.objects.exists())
            with self.assertRaises(AccessError):
                services.confirm(token)
        self.assertEqual(User.objects.count(), 1)

    def test_direct_invitation_and_approval_cannot_duplicate_identity_or_mail(self):
        from access.account_services import create_account

        item = self.verify(self.submit())
        approval = self.decision(item)
        outcomes = self.race(
            lambda: services.decide(self.context, item.pk, approval, approve=True),
            lambda: create_account(
                self.context,
                email="request-person@tfm.test",
                first_name="Persona",
                last_name="Sintética",
                area_assignments=approval["area_assignments"],
                delivery=deliver,
            ),
        )
        self.assertIn("conflict", outcomes)
        self.assertEqual(User.objects.filter(email="request-person@tfm.test").count(), 1)
        self.assertEqual(MailDelivery.objects.count(), 1)
        self.assertEqual(Link.objects.count(), 1)
        item.refresh_from_db()
        if item.status == "pending_review":
            self.assertIsNone(item.approved_user_id)
        else:
            self.assertEqual(item.status, "approved")


def access_request_race_checks():
    from unittest import defaultTestLoader

    prefix = "tests.test_access_requests.AccessRequestRaceTests."
    return defaultTestLoader.loadTestsFromNames(
        [
            prefix + name
            for name in (
                "test_two_submissions_same_email_cannot_duplicate_request_or_mail",
                "test_simultaneous_approve_reject_has_one_atomic_winner",
                "test_simultaneous_confirm_resend_cannot_verify_a_superseded_generation",
                "test_direct_invitation_and_approval_cannot_duplicate_identity_or_mail",
            )
        ]
    )
