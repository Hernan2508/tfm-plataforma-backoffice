"""Aceptación en PostgreSQL de prueba, sin tocar fixtures compartidos.

Ejecutar con run_django.py; no descubrir con unittest estándar.
Django crea su base test independiente y aplica migraciones reales.
"""

import json
import secrets
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import patch
import uuid

from django.test import TestCase
from access.models import AuditEvent, Grant, Link, LoginSession, User
from access.tokens import issue_link
from access.authorization import protect_last
from access.errors import AccessError

from acceptance_fixtures import ADMIN, AcceptanceFixtureMixin


class AccessAcceptance(AcceptanceFixtureMixin, TestCase):
    def test_PA_ACC_005_explicit_context_authorized_and_denied_without_http(self):
        from access.account_services import create_account
        from access.context import OperationContext
        from access.mail import deliver
        from access.models import MailDelivery

        correlation = uuid.uuid4()
        context = OperationContext(self.admin.pk, self.admin.session_epoch, correlation)
        with patch("access.mail.send_mail") as smtp:
            created = create_account(
                context,
                email=f"context-{uuid.uuid4().hex}@acceptance.test",
                display_name="Contexto sintético",
                scope_id=self.scope.pk,
                delivery=deliver,
            )
        smtp.assert_not_called()
        self.assertEqual(created.status, "pending")
        self.assertTrue(
            Link.objects.filter(user=created, purpose="invitation").exists()
        )
        self.assertTrue(
            MailDelivery.objects.filter(
                user=created, correlation_id=correlation
            ).exists()
        )
        success = AuditEvent.objects.get(
            account=created, action="account.create", outcome="success"
        )
        self.assertEqual(success.actor_id, self.admin.pk)
        self.assertEqual(success.scope_id, self.scope.pk)
        self.assertEqual(success.correlation_id, correlation)

        denied_correlation = uuid.uuid4()
        denied = OperationContext(
            self.reader.pk, self.reader.session_epoch, denied_correlation
        )
        before = (
            User.objects.count(),
            Link.objects.count(),
            MailDelivery.objects.count(),
        )
        with self.assertRaises(AccessError) as raised:
            create_account(
                denied,
                email=f"denied-{uuid.uuid4().hex}@acceptance.test",
                display_name="Sin concesión",
                scope_id=self.scope.pk,
                delivery=deliver,
            )
        self.assertEqual(
            (raised.exception.code, raised.exception.status), ("permission_denied", 403)
        )
        self.assertEqual(
            (User.objects.count(), Link.objects.count(), MailDelivery.objects.count()),
            before,
        )
        failure = AuditEvent.objects.get(
            correlation_id=denied_correlation, action="createUser"
        )
        self.assertEqual(failure.actor_id, self.reader.pk)
        self.assertEqual(failure.outcome, "permission_denied")
        self.assertFalse(
            AuditEvent.objects.filter(
                correlation_id=denied_correlation, outcome="success"
            ).exists()
        )

    def test_PA_ACC_005_context_stale_or_invalid_domain_input_has_no_business_effects(
        self,
    ):
        from access.account_services import create_account
        from access.context import OperationContext
        from access.mail import deliver
        from access.models import MailDelivery

        for stale, name, code, status in [
            (False, "   ", "validation_error", 400),
            (True, "Contexto revocado", "not_authenticated", 403),
        ]:
            with self.subTest(stale=stale):
                context = OperationContext(
                    self.admin.pk, self.admin.session_epoch + int(stale), uuid.uuid4()
                )
                before = (
                    User.objects.count(),
                    Link.objects.count(),
                    MailDelivery.objects.count(),
                )
                with self.assertRaises(AccessError) as raised:
                    create_account(
                        context,
                        email=f"invalid-{uuid.uuid4().hex}@acceptance.test",
                        display_name=name,
                        scope_id=self.scope.pk,
                        delivery=deliver,
                    )
                self.assertEqual(
                    (raised.exception.code, raised.exception.status), (code, status)
                )
                self.assertEqual(
                    (
                        User.objects.count(),
                        Link.objects.count(),
                        MailDelivery.objects.count(),
                    ),
                    before,
                )
                self.assertEqual(
                    AuditEvent.objects.filter(
                        correlation_id=context.correlation_id,
                        action="createUser",
                        outcome=code,
                    ).count(),
                    1,
                )
                self.assertFalse(
                    AuditEvent.objects.filter(
                        correlation_id=context.correlation_id, outcome="success"
                    ).exists()
                )

    def test_PA_ACC_005_account_outbox_and_success_audit_rollback_together(self):
        from access.mail import deliver
        from access.models import MailDelivery

        client = self.new_client(self.admin)
        before = (
            User.objects.count(),
            Link.objects.count(),
            MailDelivery.objects.count(),
            AuditEvent.objects.filter(
                action="account.create", outcome="success"
            ).count(),
        )
        email = f"rollback-{uuid.uuid4().hex}@acceptance.test"
        observed = []

        def queue_then_fail(*args, **kwargs):
            delivery = deliver(*args, **kwargs)
            observed.append(delivery.pk)
            raise RuntimeError("synthetic_failure_after_outbox_insert")

        with (
            patch("access.api.deliver", side_effect=queue_then_fail),
            self.assertLogs("access", level="ERROR") as logs,
        ):
            response = self.post(
                client,
                "/users",
                {
                    "email": email,
                    "display_name": "Rollback sintético",
                    "scope_id": str(self.scope.id),
                },
            )
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["code"], "service_unavailable")
        self.assertEqual(len(observed), 1)
        self.assertFalse(User.objects.filter(email=email).exists())
        self.assertFalse(MailDelivery.objects.filter(pk=observed[0]).exists())
        after = (
            User.objects.count(),
            Link.objects.count(),
            MailDelivery.objects.count(),
            AuditEvent.objects.filter(
                action="account.create", outcome="success"
            ).count(),
        )
        self.assertEqual(after, before)
        self.assertNotIn("synthetic_failure_after_outbox_insert", " ".join(logs.output))

    def test_SEG_ACC_004_internal_typeerror_is_sanitized_503_not_input_400(self):
        client = self.new_client(self.admin)
        marker = "synthetic_internal_detail_" + secrets.token_hex(12)
        with (
            patch("access.api.dispatch", side_effect=TypeError(marker)),
            self.assertLogs("access", level="ERROR") as logs,
        ):
            response = client.get("/api/v1/auth/me")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["code"], "service_unavailable")
        self.assertNotIn(marker, response.content.decode())
        self.assertNotIn(marker, " ".join(logs.output))
        self.assertTrue(any("TypeError" in entry for entry in logs.output))

    def test_PA_ACC_007_CA_ACC_006_admin_has_no_implicit_master_access(self):
        response = self.new_client(self.admin).get("/api/v1/masters")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["results"], [])

    def test_PA_ACC_002_CA_ACC_003_login_rotates_session_cookie(self):
        from django.conf import settings

        client = self.new_client()
        old = client.session
        old["synthetic_marker"] = uuid.uuid4().hex
        old.save()
        client.cookies[settings.SESSION_COOKIE_NAME] = old.session_key
        with patch("access.api.limit"):
            response = self.post(
                client,
                "/auth/login",
                {"email": self.reader.email, "password": self.password},
            )
        self.assertEqual(response.status_code, 200)
        cookie = response.cookies[settings.SESSION_COOKIE_NAME]
        self.assertFalse(cookie.value == old.session_key)
        self.assertTrue(cookie["httponly"])
        self.assertEqual(cookie["samesite"], "Lax")
        replay = self.new_client()
        replay.cookies[settings.SESSION_COOKIE_NAME] = old.session_key
        self.assertEqual(replay.get("/api/v1/auth/me").status_code, 403)

    def test_PA_ACC_002_CA_ACC_001_failed_login_uniform_and_no_session(self):
        inactive = self.user("inactive", self.scope, status="inactive")
        outcomes = []
        for email, password in (
            (self.reader.email, secrets.token_urlsafe(32)),
            (inactive.email, self.password),
            ("missing-" + uuid.uuid4().hex + "@acceptance.test", self.password),
        ):
            client = self.new_client()
            with patch("access.api.limit"):
                response = self.post(
                    client, "/auth/login", {"email": email, "password": password}
                )
            self.assertEqual(response.status_code, 403)
            data = response.json()
            outcomes.append((data["code"], data["message"]))
            self.assertEqual(client.get("/api/v1/auth/me").status_code, 403)
        self.assertEqual(len(set(outcomes)), 1)

    def test_PA_ACC_003_CA_ACC_001_reset_uniform_active_missing_inactive(self):
        inactive = self.user("inactive-reset", self.scope, status="inactive")
        outcomes = []
        for email in (
            self.reader.email,
            inactive.email,
            "missing-" + uuid.uuid4().hex + "@acceptance.test",
        ):
            client = self.new_client()
            with patch("access.api.limit"), patch("access.api.deliver"):
                response = self.post(
                    client, "/auth/password-reset/request", {"email": email}
                )
            self.assertEqual(response.status_code, 202)
            outcomes.append(response.json())
        self.assertEqual(outcomes[0], outcomes[1])
        self.assertEqual(outcomes[1], outcomes[2])

    def test_PA_ACC_004_invalid_password_change_preserves_credentials_and_sessions(
        self,
    ):
        first, second = self.new_client(self.reader), self.new_client(self.reader)
        new = secrets.token_urlsafe(32)
        for body in (
            {
                "current_password": secrets.token_urlsafe(32),
                "new_password": new,
                "new_password_confirm": new,
            },
            {
                "current_password": self.password,
                "new_password": new,
                "new_password_confirm": secrets.token_urlsafe(32),
            },
        ):
            response = self.post(first, "/auth/password-change", body)
            self.assertEqual(response.status_code, 400)
        self.reader.refresh_from_db()
        self.assertTrue(self.reader.check_password(self.password))
        self.assertEqual(second.get("/api/v1/auth/me").status_code, 200)

    def test_PA_ACC_007_CA_ACC_005_foreign_and_missing_indistinguishable(self):
        client = self.new_client(self.admin)
        foreign = client.get("/api/v1/users/" + str(self.outsider.pk))
        missing = client.get("/api/v1/users/" + str(uuid.uuid4()))
        self.assertEqual(foreign.status_code, 404)
        self.assertEqual(missing.status_code, 404)
        for key in ("code", "message"):
            self.assertEqual(foreign.json()[key], missing.json()[key])

    def test_PA_ACC_007_CA_ACC_006_no_self_grant(self):
        client = self.new_client(self.admin)
        response = self.post(
            client,
            "/capability-grants",
            {
                "user_id": str(self.admin.pk),
                "scope_id": str(self.scope.pk),
                "resource_id": None,
                "capability": "accounts.read",
                "delegable": False,
                "reason": "Intento sintético",
            },
        )
        self.assertEqual(response.status_code, 403)

    def test_PA_ACC_007_CA_ACC_006_master_grant_requires_explicit_resource(self):
        self.grant(self.admin, "masters.read", resource=self.master, delegable=True)
        client = self.new_client(self.admin)
        response = self.post(
            client,
            "/capability-grants",
            {
                "user_id": str(self.reader.pk),
                "scope_id": str(self.scope.pk),
                "resource_id": None,
                "capability": "masters.read",
                "delegable": False,
                "reason": "Intento sintético",
            },
        )
        self.assertIn(response.status_code, (400, 403))
        self.assertFalse(
            Grant.objects.filter(user=self.reader, capability="masters.read").exists()
        )

    def test_PA_ACC_006_CA_ACC_008_hidden_attributes_rejected(self):
        client = self.new_client(self.admin)
        response = self.post(
            client,
            "/users/" + str(self.reader.pk),
            {
                "display_name": "Cambio sintético",
                "email": "redirect@acceptance.test",
                "status": "active",
            },
            method="patch",
        )
        self.assertEqual(response.status_code, 400)
        self.reader.refresh_from_db()
        self.assertNotEqual(self.reader.email, "redirect@acceptance.test")

    def test_PA_ACC_002_PA_ACC_008_CA_ACC_002_current_vs_global_logout(self):
        first, second = self.new_client(self.reader), self.new_client(self.reader)
        self.assertEqual(self.post(first, "/auth/logout").status_code, 204)
        self.assertEqual(first.get("/api/v1/auth/me").status_code, 403)
        self.assertEqual(second.get("/api/v1/auth/me").status_code, 200)
        third = self.new_client(self.reader)
        self.assertEqual(
            self.post(second, "/auth/sessions/revoke-all").status_code, 204
        )
        self.assertEqual(second.get("/api/v1/auth/me").status_code, 403)
        self.assertEqual(third.get("/api/v1/auth/me").status_code, 403)

    def test_PA_ACC_004_CA_ACC_002_password_change_revokes_sessions_and_links(self):
        first, second = self.new_client(self.reader), self.new_client(self.reader)
        issue_link(self.reader, "reset")
        new = secrets.token_urlsafe(32)
        with patch("access.api.deliver"):
            response = self.post(
                first,
                "/auth/password-change",
                {
                    "current_password": self.password,
                    "new_password": new,
                    "new_password_confirm": new,
                },
            )
        self.assertEqual(response.status_code, 204)
        self.assertEqual(first.get("/api/v1/auth/me").status_code, 403)
        self.assertEqual(second.get("/api/v1/auth/me").status_code, 403)
        self.assertFalse(
            Link.objects.filter(user=self.reader, consumed_at__isnull=True).exists()
        )

    def test_PA_ACC_008_CA_ACC_002_idle_boundary_and_polling(self):
        from django.conf import settings

        client = self.new_client(self.reader)
        session = LoginSession.objects.get(user=self.reader)
        deadline = session.activity_at + timedelta(
            seconds=settings.POLICY["session_idle_seconds"]
        )
        with patch(
            "access.clock.now", return_value=deadline - timedelta(microseconds=1)
        ):
            self.assertEqual(client.get("/api/v1/auth/me").status_code, 200)
        session.refresh_from_db()
        self.assertEqual(
            session.activity_at
            + timedelta(seconds=settings.POLICY["session_idle_seconds"]),
            deadline,
        )
        with patch("access.clock.now", return_value=deadline):
            self.assertEqual(client.get("/api/v1/auth/me").status_code, 403)

    def test_PA_ACC_008_VT_ARQ_002_absolute_boundary(self):
        from django.conf import settings

        client = self.new_client(self.reader)
        session = LoginSession.objects.get(user=self.reader)
        deadline = session.started_at + timedelta(
            seconds=settings.POLICY["session_absolute_seconds"]
        )
        LoginSession.objects.filter(pk=session.pk).update(
            activity_at=deadline - timedelta(seconds=1)
        )
        with patch("access.clock.now", return_value=deadline):
            self.assertEqual(client.get("/api/v1/auth/me").status_code, 403)

    def test_PA_ACC_006_CA_ACC_007_deactivate_reactivate_no_old_access(self):
        self.grant(self.reader, "masters.read", resource=self.master)
        first, second, admin = (
            self.new_client(self.reader),
            self.new_client(self.reader),
            self.new_client(self.admin),
        )
        account_id = self.reader.pk
        with patch("access.api.deliver"):
            response = self.post(
                admin, f"/users/{account_id}/deactivate", {"reason": "Prueba sintética"}
            )
            self.assertEqual(response.status_code, 200)
            self.assertEqual(first.get("/api/v1/auth/me").status_code, 403)
            self.assertEqual(second.get("/api/v1/auth/me").status_code, 403)
            response = self.post(
                admin, f"/users/{account_id}/reactivate", {"reason": "Prueba sintética"}
            )
        self.assertEqual(response.status_code, 200)
        self.reader.refresh_from_db()
        self.assertEqual(self.reader.pk, account_id)
        self.assertEqual(self.reader.status, "pending")
        self.assertFalse(
            Grant.objects.filter(user=self.reader, revoked_at__isnull=True).exists()
        )
        self.assertEqual(first.get("/api/v1/auth/me").status_code, 403)

    def test_PA_ACC_006_CA_ACC_011_last_effective_admin_grant_protected(self):
        # Otro usuario tiene solo desactivación: no cuenta como administrador efectivo.
        self.grant(self.reader, "accounts.deactivate")
        grant = Grant.objects.get(user=self.admin, capability="capabilities.grant")
        with self.assertRaises(AccessError) as caught:
            protect_last(self.admin, [self.scope.pk], grant=grant)
        self.assertEqual(caught.exception.code, "last_administrator")

    def test_PA_ACC_003_CA_ACC_004_reset_one_use_and_purpose(self):
        token = issue_link(self.reader, "reset")
        client = self.new_client()
        new = secrets.token_urlsafe(32)
        body = {"token": token, "new_password": new, "new_password_confirm": new}
        with patch("access.api.limit"), patch("access.api.deliver"):
            wrong = self.post(client, "/auth/invitations/accept", body)
            self.assertEqual(wrong.status_code, 400)
            success = self.post(client, "/auth/password-reset/confirm", body)
            self.assertEqual(success.status_code, 204)
            reused = self.post(client, "/auth/password-reset/confirm", body)
            self.assertEqual(reused.status_code, 400)

    def test_PA_ACC_003_CA_ACC_007_inactive_reset_no_link(self):
        self.reader.status = "inactive"
        self.reader.save()
        client = self.new_client()
        with patch("access.api.limit"), patch("access.api.deliver") as delivery:
            response = self.post(
                client, "/auth/password-reset/request", {"email": self.reader.email}
            )
            self.assertEqual(response.status_code, 202)
            delivery.assert_not_called()
        from access.mail import process_recovery_once

        with patch("access.mail.deliver") as delivery:
            self.assertTrue(process_recovery_once())
            delivery.assert_not_called()
        self.assertFalse(Link.objects.filter(user=self.reader).exists())

    def test_PA_ACC_009_CA_ACC_009_audit_requires_permission_and_has_no_secrets(self):
        self.assertEqual(
            self.new_client(self.reader).get("/api/v1/access-events").status_code, 403
        )
        response = self.new_client(self.admin).get("/api/v1/access-events")
        self.assertEqual(response.status_code, 200)
        for record in response.json()["results"]:
            self.assertEqual(
                set(record),
                {
                    "id",
                    "actor_id",
                    "account_id",
                    "action",
                    "outcome",
                    "occurred_at",
                    "correlation_id",
                },
            )

    def test_PA_ACC_007_CA_ACC_011_revocation_effective_next_request(self):
        self.grant(self.admin, "masters.read", resource=self.master, delegable=True)
        target = self.grant(self.reader, "masters.read", resource=self.master)
        reader, admin = self.new_client(self.reader), self.new_client(self.admin)
        self.assertEqual(len(reader.get("/api/v1/masters").json()["results"]), 1)
        response = self.post(
            admin,
            f"/capability-grants/{target.pk}/revoke",
            {"reason": "Prueba de revocación inmediata"},
        )
        self.assertEqual(response.status_code, 204)
        self.assertEqual(reader.get("/api/v1/masters").json()["results"], [])

    def test_PA_ACC_003_CA_ACC_008_link_origin_not_forwarded_host(self):
        from django.conf import settings
        from access.models import MailDelivery
        from access.mail import payload_cipher

        client = self.new_client()
        with patch("access.api.limit"):
            response = client.post(
                "/api/v1/auth/password-reset/request",
                data=json.dumps({"email": self.reader.email}),
                content_type="application/json",
                HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
                HTTP_X_FORWARDED_HOST="attacker.invalid",
            )
        self.assertEqual(response.status_code, 202)
        from access.mail import process_recovery_once

        self.assertTrue(process_recovery_once())
        delivery = MailDelivery.objects.get(user=self.reader)
        body = payload_cipher().decrypt(bytes(delivery.encrypted_payload)).decode()
        self.assertTrue(
            settings.PUBLIC_BASE_URL + "/password-reset/confirm#token=" in body
        )
        self.assertFalse("attacker.invalid" in body)

    def test_PA_ACC_009_CA_ACC_010_mail_failure_durable_without_secret_error(self):
        from access.models import MailDelivery
        from access.mail import deliver, process_mail_once

        token = secrets.token_urlsafe(48)
        deliver(self.reader, "reset", token)
        with patch(
            "access.mail.send_mail",
            side_effect=RuntimeError("smtp synthetic " + token),
        ):
            self.assertTrue(process_mail_once())
        delivery = MailDelivery.objects.get(user=self.reader)
        self.assertEqual(delivery.status, "retry")
        self.assertEqual(delivery.error_code, "smtp_unavailable")
        self.assertFalse(token.encode() in bytes(delivery.encrypted_payload))
        self.assertFalse(token in delivery.error_code)
        self.assertFalse(
            token
            in json.dumps(
                list(AuditEvent.objects.values("action", "outcome", "reason"))
            )
        )

    def test_PA_ACC_009_CA_ACC_010_redis_unavailable_fails_closed(self):
        import redis

        client = self.new_client()
        with patch(
            "access.rate_limits.redis.Redis.from_url", side_effect=redis.ConnectionError
        ):
            response = self.post(
                client,
                "/auth/login",
                {"email": self.reader.email, "password": self.password},
            )
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["code"], "service_unavailable")
        self.assertFalse(LoginSession.objects.filter(user=self.reader).exists())
        self.reader.refresh_from_db()
        self.assertEqual(self.reader.status, "active")

    def test_PA_ACC_009_CA_ACC_001_real_redis_rate_limit_and_retry(self):
        from django.conf import settings
        from access.rate_limits import limit
        import redis

        origin = "synthetic-" + uuid.uuid4().hex
        request = SimpleNamespace(META={"REMOTE_ADDR": origin})
        email = "limit-" + uuid.uuid4().hex + "@acceptance.test"
        attempts = settings.POLICY["rate_limits"]["login"]["account_attempts"]
        for _ in range(attempts):
            limit(request, "login", email)
        with self.assertRaises(AccessError) as caught:
            limit(request, "login", email)
        self.assertEqual(caught.exception.code, "rate_limited")
        self.assertGreaterEqual(caught.exception.retry, 1)
        client = redis.Redis.from_url(settings.REDIS_URL)
        own_keys = list(
            client.scan_iter(match=settings.RATE_LIMIT_NAMESPACE + ":login:*")
        )
        self.assertTrue(own_keys)
        self.assertTrue(all(client.ttl(key) > 0 for key in own_keys))
        self.assertTrue(
            all(
                email.encode() not in key and origin.encode() not in key
                for key in own_keys
            )
        )
        # No borrar contadores: pertenecen al Redis efímero del runner.

    def test_PA_ACC_009_CA_ACC_003_authenticated_mutations_csrf(self):
        client = self.new_client(self.reader)
        response = client.post(
            "/api/v1/auth/sessions/revoke-all",
            data="{}",
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()["code"], "csrf_failed")
        self.assertEqual(client.get("/api/v1/auth/me").status_code, 200)

    def test_PA_ACC_006_CA_ACC_011_non_delegable_admin_cannot_replace_effective(self):
        for capability in ADMIN:
            self.grant(self.reader, capability, delegable=False)
        grant = Grant.objects.get(user=self.admin, capability="accounts.reactivate")
        with self.assertRaises(AccessError) as caught:
            protect_last(self.admin, [self.scope.pk], grant=grant)
        self.assertEqual(caught.exception.code, "last_administrator")

    def test_PA_ACC_005_invitation_email_normalization_duplicate(self):
        client = self.new_client(self.admin)
        address = "unique-" + uuid.uuid4().hex + "@acceptance.test"
        body = {
            "display_name": "Invitado sintético",
            "email": address.upper(),
            "scope_id": str(self.scope.pk),
        }
        with patch("access.api.deliver"):
            first = self.post(client, "/users", body)
            self.assertEqual(first.status_code, 201)
            self.assertEqual(first.json()["email"], address)
            self.assertEqual(first.json()["status"], "pending")
            body["email"] = address
            second = self.post(client, "/users", body)
        self.assertEqual(second.status_code, 409)
        account = User.objects.get(email=address)
        self.assertFalse(account.has_usable_password())
        self.assertFalse(Grant.objects.filter(user=account).exists())

    def test_PA_ACC_003_CA_ACC_004_expired_link_exact_boundary(self):
        token = issue_link(self.reader, "reset")
        link = Link.objects.get(user=self.reader)
        client = self.new_client()
        new = secrets.token_urlsafe(32)
        with (
            patch("access.api.limit"),
            patch("access.clock.now", return_value=link.expires_at),
        ):
            response = self.post(
                client,
                "/auth/password-reset/confirm",
                {"token": token, "new_password": new, "new_password_confirm": new},
            )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["code"], "invalid_link")
        self.reader.refresh_from_db()
        self.assertTrue(self.reader.check_password(self.password))


from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from django.db import connections
from django.test import TransactionTestCase


class ConcurrentAcceptance(AcceptanceFixtureMixin, TransactionTestCase):
    def parallel(self, tasks):
        barrier = Barrier(len(tasks))

        def execute(task):
            try:
                barrier.wait(timeout=10)
                return task().status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=len(tasks)) as pool:
            return sorted(pool.map(execute, tasks))

    def test_PA_ACC_003_CA_ACC_004_concurrent_confirmation_single_winner(self):
        token = issue_link(self.reader, "reset")
        first, second = self.new_client(), self.new_client()
        new = secrets.token_urlsafe(32)
        body = {"token": token, "new_password": new, "new_password_confirm": new}
        with patch("access.api.limit"), patch("access.api.deliver"):
            statuses = self.parallel(
                [
                    lambda: self.post(first, "/auth/password-reset/confirm", body),
                    lambda: self.post(second, "/auth/password-reset/confirm", body),
                ]
            )
        self.assertEqual(statuses, [204, 400])
        self.assertEqual(
            Link.objects.filter(user=self.reader, consumed_at__isnull=False).count(), 1
        )

    def test_PA_ACC_006_CA_ACC_011_concurrent_critical_revocation_single_winner(self):
        for capability in ADMIN:
            self.grant(self.reader, capability, delegable=True)
        operator = self.user("revoker", self.scope)
        self.grant(operator, "capabilities.revoke")
        self.grant(operator, "capabilities.grant", delegable=True)
        first, second = self.new_client(operator), self.new_client(operator)
        targets = [
            Grant.objects.get(user=user, capability="capabilities.grant")
            for user in (self.admin, self.reader)
        ]
        statuses = self.parallel(
            [
                lambda: self.post(
                    first,
                    f"/capability-grants/{targets[0].pk}/revoke",
                    {"reason": "Concurrencia sintética"},
                ),
                lambda: self.post(
                    second,
                    f"/capability-grants/{targets[1].pk}/revoke",
                    {"reason": "Concurrencia sintética"},
                ),
            ]
        )
        self.assertEqual(statuses, [204, 409])
        self.assertEqual(
            Grant.objects.filter(
                pk__in=[g.pk for g in targets], revoked_at__isnull=True
            ).count(),
            1,
        )

    def test_PA_ACC_006_CA_ACC_011_concurrent_deactivation_single_winner(self):
        for capability in ADMIN:
            self.grant(self.reader, capability, delegable=True)
        operator = self.user("state-operator", self.scope)
        self.grant(operator, "accounts.deactivate")
        first, second = self.new_client(operator), self.new_client(operator)
        statuses = self.parallel(
            [
                lambda: self.post(
                    first,
                    f"/users/{self.admin.pk}/deactivate",
                    {"reason": "Concurrencia sintética"},
                ),
                lambda: self.post(
                    second,
                    f"/users/{self.reader.pk}/deactivate",
                    {"reason": "Concurrencia sintética"},
                ),
            ]
        )
        self.assertEqual(statuses, [200, 409])
        self.assertEqual(
            User.objects.filter(
                pk__in=[self.admin.pk, self.reader.pk], status="active"
            ).count(),
            1,
        )
