import hashlib
import json
import re
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier
from unittest.mock import patch

from django.conf import settings
from django.core import mail
from django.db import close_old_connections, connection, transaction
from django.test import Client, TransactionTestCase, override_settings
from jsonschema import Draft202012Validator, FormatChecker

from access import clock
from access.api import contract
from access.authorization import ADMIN_CAPABILITIES, lock_scopes, protect_last
from access.mail import process_mail_once
from access.models import (
    Area,
    AuditEvent,
    Grant,
    Link,
    LoginSession,
    Master,
    Membership,
    Scope,
    User,
)
from access.tokens import issue_link


@override_settings(
    EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend", ALLOWED_HOSTS=["testserver"]
)
class AccessTests(TransactionTestCase):
    password = "Prueba individual extensa 2026!"

    def setUp(self):
        self.a = Scope.objects.create(name="ambito-a")
        self.b = Scope.objects.create(name="ambito-b")
        self.admin = User.objects.create_user(
            "admin@tfm.test",
            self.password,
            display_name="Admin sintético",
            scope=self.a,
            status="active",
        )
        self.user = User.objects.create_user(
            "user@tfm.test",
            self.password,
            display_name="Usuario sintético",
            scope=self.a,
            status="active",
        )
        self.other = User.objects.create_user(
            "other@tfm.test",
            self.password,
            display_name="Otro ámbito",
            scope=self.b,
            status="active",
        )
        self.master = Master.objects.create(scope=self.a, name="Sintética A")
        Master.objects.create(scope=self.b, name="Sintética B")
        for capability in settings.POLICY["capabilities"]:
            Grant.objects.create(
                user=self.admin,
                scope=self.a,
                resource=self.master if capability.startswith("masters.") else None,
                capability=capability,
                granted_by=self.admin,
                delegable=True,
                reason="test",
            )
        area = Area.objects.create(scope=self.a, code="COM", name="COM")
        Membership.objects.create(
            user=self.admin, area=area, role="administrator", created_by=self.admin
        )
        self.client = Client(enforce_csrf_checks=True)
        self.token = self.client.get("/api/v1/auth/csrf").json()["csrf_token"]
        self.limiter = patch("access.api.limit")
        self.limiter.start()
        self.addCleanup(self.limiter.stop)
        namespace = override_settings(RATE_LIMIT_NAMESPACE=f"tfm:access-tests:{uuid.uuid4().hex}")
        namespace.enable()
        self.addCleanup(namespace.disable)

    def post(self, path, data=None, client=None):
        c = client or self.client
        token = c.cookies["tfm_csrftoken"].value
        return c.post(
            "/api/v1" + path,
            json.dumps(data or {}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=token,
        )

    def login(self, user=None, client=None):
        c = client or self.client
        c.get("/api/v1/auth/csrf")
        response = self.post(
            "/auth/login", {"email": (user or self.admin).email, "password": self.password}, c
        )
        self.assertEqual(response.status_code, 200, response.content)
        return response

    def test_anonymous_csrf_and_login_rotation(self):
        for route in (
            "/auth/login",
            "/auth/password-reset/request",
            "/auth/password-reset/confirm",
            "/auth/invitations/accept",
            "/auth/logout",
        ):
            response = self.client.post("/api/v1" + route, "{}", content_type="application/json")
            self.assertEqual(response.status_code, 403)
            self.assertEqual(response.json()["code"], "csrf_failed")
        self.client.session["prelogin"] = "test"
        self.client.session.save()
        old_csrf = self.client.cookies["tfm_csrftoken"].value
        self.login()
        self.assertNotEqual(old_csrf, self.client.cookies["tfm_csrftoken"].value)
        self.assertTrue(self.client.cookies["tfm_sessionid"]["httponly"])

    def test_scope_and_unknown_attributes(self):
        self.login()
        self.assertEqual(self.client.get("/api/v1/users/" + str(self.other.pk)).status_code, 404)
        response = self.client.patch(
            "/api/v1/users/" + str(self.user.pk),
            json.dumps({"display_name": "Cambio", "email": "hack@tfm.test"}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            self.post(
                "/capability-grants",
                {
                    "user_id": str(self.admin.pk),
                    "scope_id": str(self.a.pk),
                    "resource_id": None,
                    "capability": "masters.read",
                    "delegable": True,
                    "reason": "test",
                },
            ).status_code,
            403,
        )

    def test_delegation_current_permissions_and_catalog(self):
        self.assertFalse(Membership.objects.filter(user=self.user).exists())
        self.login()
        data = {
            "user_id": str(self.user.pk),
            "scope_id": str(self.a.pk),
            "resource_id": str(self.master.pk),
            "capability": "masters.edit",
            "delegable": False,
            "reason": "test",
        }
        response = self.post("/capability-grants", data)
        self.assertEqual(response.status_code, 201, response.content)
        c = Client(enforce_csrf_checks=True)
        self.login(self.user, c)
        self.assertEqual(c.get("/api/v1/users").status_code, 403)
        results = c.get("/api/v1/masters").json()["results"]
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["available_operations"], [])
        self.assertEqual(
            self.post(
                "/capability-grants/" + response.json()["id"] + "/revoke", {"reason": "test"}
            ).status_code,
            204,
        )
        self.assertEqual(c.get("/api/v1/masters").status_code, 403)
        self.login(self.user, c)
        response = c.get("/api/v1/masters")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["results"], [])

    def test_real_session_revocation_and_idle_absolute(self):
        self.login(self.user)
        c = Client(enforce_csrf_checks=True)
        self.login(self.user, c)
        self.assertEqual(self.post("/auth/sessions/revoke-all").status_code, 204)
        self.assertEqual(c.get("/api/v1/auth/me").status_code, 403)
        self.login(self.user)
        s = LoginSession.objects.get(key=self.client.cookies["tfm_sessionid"].value)
        original_activity = s.activity_at
        with patch(
            "access.clock.now",
            return_value=s.activity_at
            + timedelta(seconds=settings.POLICY["session_idle_seconds"] - 1),
        ):
            self.assertEqual(self.client.get("/api/v1/auth/me").status_code, 200)
        s.refresh_from_db()
        self.assertEqual(s.activity_at, original_activity)
        with patch(
            "access.clock.now",
            return_value=s.activity_at + timedelta(seconds=settings.POLICY["session_idle_seconds"]),
        ):
            self.assertEqual(self.client.get("/api/v1/auth/me").json()["code"], "session_expired")
        self.login(self.user)
        s = LoginSession.objects.get(key=self.client.cookies["tfm_sessionid"].value)
        with patch(
            "access.clock.now",
            return_value=s.started_at
            + timedelta(seconds=settings.POLICY["session_absolute_seconds"]),
        ):
            self.assertEqual(self.post("/auth/activity").json()["code"], "session_expired")

    def test_deleted_server_session_cannot_be_resurrected(self):
        from django.contrib.sessions.models import Session

        self.login(self.user)
        key = self.client.cookies["tfm_sessionid"].value
        Session.objects.filter(session_key=key).delete()
        self.assertEqual(self.client.get("/api/v1/auth/me").status_code, 403)

    def test_reset_single_use_and_notice(self):
        self.login(self.user)
        prior_cookie = self.client.cookies["tfm_sessionid"].value
        anonymous = Client(enforce_csrf_checks=True)
        anonymous.get("/api/v1/auth/csrf")
        valid = self.post("/auth/password-reset/request", {"email": self.user.email}, anonymous)
        invalid = self.post("/auth/password-reset/request", {"email": "absent@tfm.test"}, anonymous)
        self.assertEqual(valid.content, invalid.content)
        self.assertEqual(len(mail.outbox), 0)
        self.assertTrue(process_mail_once())
        token = re.search(r"#token=(\S+)", mail.outbox[0].body).group(1)
        self.assertFalse(Link.objects.filter(digest=token).exists())
        data = {
            "token": token,
            "new_password": "Nueva frase individual 2026!",
            "new_password_confirm": "Nueva frase individual 2026!",
        }
        reused = self.post(
            "/auth/password-reset/confirm",
            {**data, "new_password": self.password, "new_password_confirm": self.password},
            anonymous,
        )
        self.assertEqual(reused.status_code, 400)
        self.assertEqual(reused.json()["code"], "validation_error")
        self.assertEqual(reused.json()["message"], "Elige una contraseña distinta de la actual.")
        self.assertEqual(
            self.post("/auth/password-reset/confirm", data, anonymous).status_code, 204
        )
        self.assertTrue(process_mail_once())
        self.assertEqual(
            self.post("/auth/password-reset/confirm", data, anonymous).json()["code"],
            "invalid_link",
        )
        self.assertEqual(self.client.get("/api/v1/auth/me").status_code, 403)
        self.assertFalse(LoginSession.objects.get(key=prior_cookie).revoked_at is None)
        self.assertEqual(len(mail.outbox), 2)

    def test_invitation_reactivation_retains_id(self):
        self.login()
        created = self.post(
            "/users",
            {
                "display_name": "Alta sintética",
                "email": " New@TFM.TEST ",
                "scope_id": str(self.a.pk),
            },
        )
        self.assertEqual(created.status_code, 201, created.content)
        self.assertEqual(created.json()["email"], "new@tfm.test")
        duplicate = self.post(
            "/users",
            {"display_name": "Duplicado", "email": "New@TFM.TEST", "scope_id": str(self.a.pk)},
        )
        self.assertEqual(duplicate.status_code, 409)
        uid = created.json()["id"]
        self.assertTrue(process_mail_once())
        token = re.search(r"#token=(\S+)", mail.outbox[-1].body).group(1)
        data = {
            "token": token,
            "new_password": self.password,
            "new_password_confirm": self.password,
        }
        self.assertEqual(self.post("/auth/invitations/accept", data).status_code, 204)
        self.assertEqual(
            self.post("/users/" + uid + "/deactivate", {"reason": "prueba"}).status_code, 200
        )
        reactivated = self.post("/users/" + uid + "/reactivate", {"reason": "prueba"})
        self.assertEqual(reactivated.json()["status"], "pending")
        self.assertEqual(reactivated.json()["id"], uid)
        self.assertEqual(self.post("/auth/invitations/accept", data).status_code, 400)

    def test_token_concurrency_only_one_success(self):
        token = issue_link(self.user, "reset")
        barrier = Barrier(2)
        password = "Nueva frase para concurrencia 2026!"

        def confirm():
            close_old_connections()
            c = Client(enforce_csrf_checks=True)
            c.get("/api/v1/auth/csrf")
            barrier.wait()
            response = self.post(
                "/auth/password-reset/confirm",
                {
                    "token": token,
                    "new_password": password,
                    "new_password_confirm": password,
                },
                c,
            )
            close_old_connections()
            return response.status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(confirm) for _ in range(2)]
            self.assertEqual(sorted(f.result() for f in futures), [204, 400])

    def test_last_administrator_concurrent(self):
        second = User.objects.create_user(
            "second@tfm.test", self.password, display_name="Segundo", scope=self.a, status="active"
        )
        Membership.objects.create(
            user=second,
            area=Area.objects.get(scope=self.a),
            role="administrator",
            created_by=self.admin,
        )
        for capability in ADMIN_CAPABILITIES:
            Grant.objects.create(
                user=second,
                scope=self.a,
                capability=capability,
                delegable=True,
                granted_by=self.admin,
                reason="test",
            )
        barrier = Barrier(2)

        def deactivate(account_id):
            close_old_connections()
            barrier.wait()
            try:
                with transaction.atomic():
                    lock_scopes([self.a.pk])
                    account = User.objects.select_for_update().get(pk=account_id)
                    protect_last(account, [self.a.pk])
                    account.status = "inactive"
                    account.save()
                return "success"
            except Exception as exc:
                return getattr(exc, "code", type(exc).__name__)
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(deactivate, u.pk) for u in (self.admin, second)]
            self.assertEqual(sorted(f.result() for f in futures), ["last_administrator", "success"])

    def test_contract_response_me(self):
        response = self.login()
        expanded = {"$ref": "#/components/schemas/Me", "components": contract()["components"]}
        Draft202012Validator(expanded, format_checker=FormatChecker()).validate(response.json())
        self.assertEqual(connection.vendor, "postgresql")
        events = json.dumps(list(AuditEvent.objects.values()), default=str)
        self.assertNotIn(self.password, events)

    def test_last_administrator_each_required_grant(self):
        for capability in ADMIN_CAPABILITIES:
            grant = Grant.objects.get(user=self.admin, scope=self.a, capability=capability)
            with transaction.atomic():
                lock_scopes([self.a.pk])
                with self.assertRaises(Exception) as caught:
                    protect_last(self.admin, [self.a.pk], grant)
                self.assertEqual(caught.exception.code, "last_administrator")

    def test_last_administrator_concurrent_revocations(self):
        second = User.objects.create_user(
            "second@tfm.test", self.password, display_name="Segundo", scope=self.a, status="active"
        )
        Membership.objects.create(
            user=second,
            area=Area.objects.get(scope=self.a),
            role="administrator",
            created_by=self.admin,
        )
        for capability in ADMIN_CAPABILITIES:
            Grant.objects.create(
                user=second,
                scope=self.a,
                capability=capability,
                delegable=True,
                granted_by=self.admin,
                reason="test",
            )
        barrier = Barrier(2)

        def revoke(account_id):
            close_old_connections()
            barrier.wait()
            try:
                with transaction.atomic():
                    lock_scopes([self.a.pk])
                    target = (
                        Grant.objects.select_for_update()
                        .select_related("user")
                        .get(user_id=account_id, capability="capabilities.grant")
                    )
                    protect_last(target.user, [self.a.pk], target)
                    target.revoked_at = clock.now()
                    target.save()
                return "success"
            except Exception as exc:
                return getattr(exc, "code", type(exc).__name__)
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(revoke, u.pk) for u in (self.admin, second)]
            self.assertEqual(sorted(f.result() for f in futures), ["last_administrator", "success"])

    def test_mail_failure_diagnostic_and_password_change(self):
        from access.mail import deliver, process_mail_once
        from access.models import MailDelivery

        delivery = deliver(self.user, "reset", issue_link(self.user, "reset"))
        with patch(
            "access.mail.send_mail",
            side_effect=ConnectionRefusedError("sensitive token must not persist"),
        ):
            self.assertTrue(process_mail_once())
        delivery.refresh_from_db()
        self.assertEqual(delivery.error_code, "smtp_unavailable")
        self.assertEqual(delivery.status, "retry")
        self.login(self.user)
        self.assertEqual(
            self.post(
                "/auth/password-change",
                {
                    "current_password": self.password,
                    "new_password": "Otra frase suficientemente larga 2026!",
                    "new_password_confirm": "Otra frase suficientemente larga 2026!",
                },
            ).status_code,
            204,
        )
        self.assertEqual(self.client.get("/api/v1/auth/me").status_code, 403)
        self.assertNotIn("sensitive-token", str(list(MailDelivery.objects.values())))

    def test_limiter_fail_closed_and_pseudonymized(self):
        import redis

        from access.rate_limits import limit

        with patch("access.rate_limits.redis.Redis.from_url") as factory:
            factory.return_value.eval.side_effect = redis.ConnectionError("offline")
            with self.assertRaises(Exception) as caught:
                limit(self.client.request().wsgi_request, "login", "secret@tfm.test")
            self.assertEqual(caught.exception.code, "service_unavailable")
        with patch("access.rate_limits.redis.Redis.from_url") as factory:
            factory.return_value.eval.return_value = [1, 900]
            limit(self.client.request().wsgi_request, "login", "secret@tfm.test")
            self.assertNotIn("secret@tfm.test", str(factory.return_value.eval.call_args_list))

    def test_redis_real_limit_does_not_change_account_state(self):
        from access.rate_limits import limit

        namespace = "tfm:backend-tests:" + uuid.uuid4().hex
        request = self.client.request().wsgi_request
        with override_settings(RATE_LIMIT_NAMESPACE=namespace):
            for _ in range(settings.POLICY["rate_limits"]["login"]["account_attempts"]):
                limit(request, "login", self.user.email)
            with self.assertRaises(Exception) as caught:
                limit(request, "login", self.user.email)
            self.assertEqual(caught.exception.code, "rate_limited")
            self.assertGreater(caught.exception.retry, 0)
        self.user.refresh_from_db()
        self.assertEqual(self.user.status, "active")
        # Test keys expire under their own namespace; shared counters untouched.

    def test_three_failed_logins_block_for_a_day(self):
        data = {"email": self.user.email, "password": "incorrecta"}
        for _ in range(2):
            self.assertEqual(self.post("/auth/login", data).status_code, 403)
        self.login(self.user, Client(enforce_csrf_checks=True))
        for _ in range(2):
            self.assertEqual(self.post("/auth/login", data).status_code, 403)
        blocked = self.post("/auth/login", data)
        self.assertEqual(blocked.status_code, 429)
        self.assertEqual(blocked["Retry-After"], "86400")
        data["password"] = self.password
        self.assertEqual(self.post("/auth/login", data).status_code, 429)

    def test_recovery_never_calls_smtp_on_request_thread(self):
        with patch(
            "access.mail.send_mail", side_effect=AssertionError("SMTP must be worker only")
        ) as smtp:
            for email in (self.user.email, "missing@tfm.test", self.other.email):
                response = self.post("/auth/password-reset/request", {"email": email})
                self.assertEqual(response.status_code, 202)
            smtp.assert_not_called()

    def test_recovery_resolution_is_durable_and_uniform_before_worker(self):
        from django.test.utils import CaptureQueriesContext

        from access.models import RecoveryRequest

        inactive = User.objects.create_user(
            "inactive-reset@tfm.test",
            self.password,
            display_name="Inactivo",
            scope=self.a,
            status="inactive",
        )
        pending = User.objects.create_user(
            "pending-reset@tfm.test", display_name="Pendiente", scope=self.a
        )
        for email in (self.user.email, inactive.email, pending.email, "missing-reset@tfm.test"):
            with CaptureQueriesContext(connection) as queries:
                response = self.post("/auth/password-reset/request", {"email": email})
            self.assertEqual(response.status_code, 202)
            self.assertFalse(any('FROM "access_user"' in query["sql"] for query in queries))
        self.assertEqual(RecoveryRequest.objects.filter(status="pending").count(), 4)
        self.assertEqual(Link.objects.count(), 0)
        self.assertEqual(len(mail.outbox), 0)
        for item in RecoveryRequest.objects.all():
            self.assertNotIn(b"@tfm.test", bytes(item.encrypted_email))
        while process_mail_once():
            pass
        self.assertEqual(RecoveryRequest.objects.filter(status="processed").count(), 4)
        self.assertEqual(Link.objects.count(), 1)
        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(mail.outbox[0].to, [self.user.email])
        for item in RecoveryRequest.objects.all():
            audit = AuditEvent.objects.get(
                correlation_id=item.correlation_id, action="password_reset.resolve"
            )
            self.assertEqual(
                audit.outcome, "queued" if audit.account_id == self.user.pk else "ignored"
            )

    def test_expired_altered_wrong_purpose_tokens(self):
        token = issue_link(self.user, "reset")
        data = {
            "token": token,
            "new_password": self.password,
            "new_password_confirm": self.password,
        }
        self.assertEqual(self.post("/auth/invitations/accept", data).json()["code"], "invalid_link")
        data["token"] = token + "altered"
        self.assertEqual(
            self.post("/auth/password-reset/confirm", data).json()["code"], "invalid_link"
        )
        data["token"] = token
        link = Link.objects.get(digest=hashlib.sha256(token.encode()).hexdigest())
        with patch("access.clock.now", return_value=link.expires_at):
            response = self.post("/auth/password-reset/confirm", data)
            self.assertEqual(response.json()["code"], "invalid_link")
        audit = AuditEvent.objects.get(correlation_id=response.json()["correlation_id"])
        self.assertEqual(audit.account_id, self.user.pk)
        self.assertEqual(audit.scope_id, self.a.pk)
        self.assertEqual(audit.outcome, "invalid_link")
        self.assertNotIn(token, str(list(AuditEvent.objects.values())))

    def test_filters_empty_invalid_and_audit_visibility(self):
        self.login()
        baseline = self.client.get("/api/v1/users").json()["count"]
        self.assertEqual(
            self.client.get("/api/v1/users?status=&scope_id=").json()["count"], baseline
        )
        for query in ("status=untrusted", "scope_id=bad", "page=0", "page_size=101"):
            self.assertEqual(self.client.get("/api/v1/users?" + query).status_code, 400)
        AuditEvent.objects.create(
            account=self.other, scope=self.b, action="other.scope", outcome="test"
        )
        events = self.client.get("/api/v1/access-events").json()["results"]
        self.assertFalse(any(event["action"] == "other.scope" for event in events))

    def test_unexpected_error_never_exposes_secrets_in_debug(self):
        for error in (RuntimeError, TypeError):
            with self.subTest(error=error.__name__), override_settings(DEBUG=True):
                with patch("access.api.dispatch", side_effect=error("secret-body-token")):
                    with self.assertLogs("access", level="ERROR") as logs:
                        response = self.client.get("/api/v1/auth/csrf")
                self.assertEqual(response.status_code, 503)
                self.assertEqual(response.json()["code"], "service_unavailable")
                self.assertIn(response.json()["correlation_id"], str(logs.output))
                self.assertNotIn("secret-body-token", response.content.decode())
                self.assertNotIn("secret-body-token", str(logs.output))

    def test_domain_rejection_is_not_audited_again_by_http(self):
        self.login(self.user)
        response = self.post(
            "/users",
            {
                "email": "denied@tfm.test",
                "display_name": "Denegada",
                "scope_id": str(self.a.pk),
            },
        )
        self.assertEqual(response.status_code, 403)
        events = AuditEvent.objects.filter(correlation_id=response.json()["correlation_id"])
        self.assertEqual(events.count(), 1)
        self.assertEqual(events.get().outcome, "permission_denied")
        self.assertFalse(User.objects.filter(email="denied@tfm.test").exists())

    def test_bootstrap_idempotent_synthetic_profiles(self):
        import io

        from django.core.management import call_command

        with patch.dict("os.environ", {"TFM_BOOTSTRAP_PASSWORD": self.password}):
            output = io.StringIO()
            call_command(
                "bootstrap_local", email="bootstrap@tfm.test", scenarios=True, stdout=output
            )
            before = list(User.objects.values_list("id", "password", "status"))
            call_command(
                "bootstrap_local", email="bootstrap@tfm.test", scenarios=True, stdout=output
            )
            self.assertEqual(before, list(User.objects.values_list("id", "password", "status")))
            self.assertNotIn(self.password, output.getvalue())
            self.assertEqual(
                User.objects.filter(
                    email__in=[
                        prefix + "@tfm.test"
                        for prefix in (
                            "admin-cuentas",
                            "autorizador",
                            "lector",
                            "editor",
                            "sin-facultades",
                            "inactivo",
                        )
                    ]
                ).count(),
                6,
            )
