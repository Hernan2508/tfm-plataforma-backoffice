"""Fixed seven-day server sessions; ordinary sessions and revocations stay bounded."""

import json
import tempfile
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from django.conf import settings
from django.contrib.sessions.models import Session
from django.core.exceptions import ImproperlyConfigured
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import Client, SimpleTestCase, TransactionTestCase, override_settings

from access import account_services, password_services
from access.context import AuditContext, OperationContext
from access.models import Area, AuditEvent, Grant, LoginSession, Membership, Scope, User
from access.policy import load_policy
from access.session_limits import session_deadlines
from access.tokens import issue_link


class RememberPolicyTests(SimpleTestCase):
    def test_policy_requires_positive_integer_and_ordered_session_limits(self):
        source = Path(settings.BASE_DIR).parent / "contracts/local-access-policy.json"
        raw = json.loads(source.read_text(encoding="utf-8-sig"))
        self.assertEqual(load_policy(source)["remember_session_seconds"], 604800)
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / "policy.json"
            for value in (True, 0, -1, 1.5, "604800", 1):
                raw["pending_decisions"]["ACC-PEN-004"]["remember_session_seconds"] = value
                target.write_text(json.dumps(raw), encoding="utf-8")
                with self.subTest(value=value), self.assertRaises(ImproperlyConfigured):
                    load_policy(target)


@override_settings(
    ALLOWED_HOSTS=["testserver"], PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"]
)
class RememberSessionTests(TransactionTestCase):
    password = "Synthetic secure password for login 2026!"

    def setUp(self):
        self.scope = Scope.objects.create(name="remember-synthetic")
        self.user = User.objects.create_user(
            "remember-user@tfm.test",
            self.password,
            display_name="Usuario sintético",
            scope=self.scope,
            status="active",
        )
        self.admin = User.objects.create_user(
            "remember-admin@tfm.test",
            display_name="Admin sintético",
            scope=self.scope,
            status="active",
        )
        for capability in ("accounts.deactivate", "accounts.sessions.revoke"):
            Grant.objects.create(
                user=self.admin,
                scope=self.scope,
                capability=capability,
                granted_by=self.admin,
                reason="Synthetic revocation",
            )
        limiter = patch("access.api.limit")
        limiter.start()
        self.addCleanup(limiter.stop)

    def post(self, client, path, data):
        return client.post(
            "/api/v1" + path,
            json.dumps(data),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
        )

    def login(self, remember=True, *, omitted=False):
        client = Client(enforce_csrf_checks=True)
        client.get("/api/v1/auth/csrf")
        data = {"email": self.user.email, "password": self.password}
        if not omitted:
            data["remember_me"] = remember
        response = self.post(client, "/auth/login", data)
        self.assertEqual(response.status_code, 200)
        session = LoginSession.objects.get(key=client.cookies[settings.SESSION_COOKIE_NAME].value)
        return client, response, session

    def test_boolean_input_and_browser_vs_fixed_persistent_cookies(self):
        for omitted, remember in ((True, False), (False, False), (False, True)):
            client, response, session = self.login(remember, omitted=omitted)
            cookie = response.cookies[settings.SESSION_COOKIE_NAME]
            self.assertTrue(cookie["httponly"])
            self.assertEqual(session.remember_me, remember)
            if remember:
                self.assertTrue(cookie["expires"])
                self.assertTrue(604790 <= int(cookie["max-age"]) <= 604800)
                self.assertEqual(
                    Session.objects.get(session_key=session.pk).expire_date,
                    session_deadlines(session)[1],
                )
                self.assertEqual(
                    session_deadlines(session), (session.started_at + timedelta(days=7),) * 2
                )
            else:
                self.assertEqual((cookie["expires"], cookie["max-age"]), ("", ""))
                self.assertEqual(
                    session_deadlines(session),
                    (
                        session.activity_at + timedelta(minutes=30),
                        session.started_at + timedelta(hours=8),
                    ),
                )
            self.assertEqual(
                tuple(
                    datetime.fromisoformat(response.json()["session"][key])
                    for key in ("idle_expires_at", "absolute_expires_at")
                ),
                session_deadlines(session),
            )
            stored = (
                client.session.get_decoded()
                if hasattr(client.session, "get_decoded")
                else dict(client.session)
            )
            self.assertNotIn("password", stored)
            self.assertNotIn("token", stored)
        for value in (None, 0, 1, "true", [], {}):
            client = Client(enforce_csrf_checks=True)
            client.get("/api/v1/auth/csrf")
            self.assertEqual(
                self.post(
                    client,
                    "/auth/login",
                    {"email": self.user.email, "password": self.password, "remember_me": value},
                ).status_code,
                400,
            )

    def test_remembered_activity_and_reads_never_slide_seven_day_boundary(self):
        client, response, session = self.login()
        deadline = session.started_at + timedelta(days=7)
        expiry = Session.objects.get(pk=session.pk).expire_date
        with patch("access.clock.now", return_value=deadline - timedelta(seconds=1)):
            self.assertEqual(self.post(client, "/auth/activity", {}).status_code, 204)
            result = client.get("/api/v1/auth/me")
            self.assertEqual(result.status_code, 200)
            self.assertEqual(
                datetime.fromisoformat(result.json()["session"]["absolute_expires_at"]), deadline
            )
            self.assertNotIn(settings.SESSION_COOKIE_NAME, result.cookies)
        self.assertEqual(Session.objects.get(pk=session.pk).expire_date, expiry)
        with patch("access.clock.now", return_value=deadline):
            self.assertEqual(client.get("/api/v1/auth/me").status_code, 403)
        session.refresh_from_db()
        self.assertIsNotNone(session.revoked_at)

    def test_changed_policy_neither_shortens_nor_extends_issued_remembered_session(self):
        client, _, session = self.login()
        deadline = session.started_at + timedelta(days=7)
        self.assertEqual(session.remember_expires_at, deadline)
        with (
            override_settings(POLICY={**settings.POLICY, "remember_session_seconds": 28800}),
            patch("access.clock.now", return_value=deadline - timedelta(days=1)),
        ):
            response = client.get("/api/v1/auth/me")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(
                datetime.fromisoformat(response.json()["session"]["absolute_expires_at"]), deadline
            )
            self.assertEqual(
                datetime.fromisoformat(response.json()["session"]["idle_expires_at"]), deadline
            )
        self.assertEqual(Session.objects.get(pk=session.pk).expire_date, deadline)
        with (
            override_settings(POLICY={**settings.POLICY, "remember_session_seconds": 1209600}),
            patch("access.clock.now", return_value=deadline),
        ):
            self.assertEqual(client.get("/api/v1/auth/me").status_code, 403)

    def test_ordinary_idle_and_absolute_boundaries_and_missing_database_session(self):
        client, _, session = self.login(False)
        with patch("access.clock.now", return_value=session.activity_at + timedelta(minutes=30)):
            self.assertEqual(client.get("/api/v1/auth/me").status_code, 403)
        client, _, session = self.login(False)
        LoginSession.objects.filter(pk=session.pk).update(
            activity_at=session.started_at + timedelta(hours=8)
        )
        with patch("access.clock.now", return_value=session.started_at + timedelta(hours=8)):
            self.assertEqual(client.get("/api/v1/auth/me").status_code, 403)
        client, _, session = self.login()
        Session.objects.filter(pk=session.pk).delete()
        self.assertEqual(client.get("/api/v1/auth/me").status_code, 403)
        self.assertFalse(Session.objects.filter(pk=session.pk).exists())

    def test_all_existing_revocation_flows_invalidate_remembered_sessions(self):
        # Configuration authority requires the current role as well as the explicit grants.
        area = Area.objects.create(scope=self.scope, code="SYN-REMEMBER", name="Remember synthetic")
        Membership.objects.create(
            user=self.admin, area=area, role="administrator", created_by=self.admin
        )
        for action in ("logout", "own", "admin", "password", "reset", "deactivate"):
            client, _, session = self.login()
            self.user.refresh_from_db()
            context = OperationContext(self.user.pk, self.user.session_epoch, uuid4())
            admin = OperationContext(self.admin.pk, self.admin.session_epoch, uuid4())
            if action == "logout":
                self.assertEqual(self.post(client, "/auth/logout", {}).status_code, 204)
            elif action == "own":
                self.assertEqual(
                    self.post(client, "/auth/sessions/revoke-all", {}).status_code, 204
                )
            elif action == "admin":
                account_services.revoke_account_sessions(admin, self.user.pk, "Synthetic revoke")
            elif action == "password":
                new = "Different synthetic secure password 2026!"
                password_services.change_password(
                    context,
                    {
                        "current_password": self.password,
                        "new_password": new,
                        "new_password_confirm": new,
                    },
                    delivery=lambda *args, **kwargs: None,
                )
                self.password = new
            elif action == "reset":
                new = "Reset synthetic secure password 2026!"
                token = issue_link(self.user, "reset")
                password_services.confirm_link(
                    AuditContext(uuid4()),
                    {"token": token, "new_password": new, "new_password_confirm": new},
                    "reset",
                    delivery=lambda *args, **kwargs: None,
                )
                self.password = new
            else:
                account_services.deactivate_account(admin, self.user.pk, "Synthetic deactivate")
            self.assertEqual(client.get("/api/v1/auth/me").status_code, 403)
            session.refresh_from_db()
            self.assertIsNotNone(session.revoked_at)

    def test_failed_login_audit_rolls_back_session_and_does_not_emit_credentials(self):
        client = Client(enforce_csrf_checks=True)
        client.get("/api/v1/auth/csrf")
        with patch(
            "access.session_services.event", side_effect=RuntimeError("Synthetic audit failure")
        ):
            response = self.post(
                client,
                "/auth/login",
                {"email": self.user.email, "password": self.password, "remember_me": True},
            )
        self.assertEqual(response.status_code, 503)
        self.assertFalse(LoginSession.objects.exists())
        self.assertFalse(AuditEvent.objects.filter(action="login", outcome="success").exists())
        self.assertEqual(client.get("/api/v1/auth/me").status_code, 403)
        self.assertNotIn(self.password.encode(), response.content)


class RememberMigrationTests(TransactionTestCase):
    def test_existing_session_registry_defaults_false_without_changing_dates(self):
        executor = MigrationExecutor(connection)
        latest = executor.loader.graph.leaf_nodes()
        old = [("access", "0006_area_membership")]
        executor.migrate(old)
        try:
            apps = executor.loader.project_state(old).apps
            scope = apps.get_model("access", "Scope").objects.create(
                name="remember-migration-synthetic"
            )
            user = apps.get_model("access", "User").objects.create(
                email="remember-migration@tfm.test", display_name="Legado sintético", scope=scope
            )
            session = apps.get_model("access", "LoginSession").objects.create(
                key=uuid4().hex, user=user, epoch=3
            )
            before = (
                session.key,
                session.epoch,
                session.started_at,
                session.activity_at,
                session.revoked_at,
            )
            MigrationExecutor(connection).migrate(latest)
            result = LoginSession.objects.get(pk=session.key)
            self.assertFalse(result.remember_me)
            self.assertIsNone(result.remember_expires_at)
            self.assertEqual(
                (
                    result.key,
                    result.epoch,
                    result.started_at,
                    result.activity_at,
                    result.revoked_at,
                ),
                before,
            )
        finally:
            MigrationExecutor(connection).migrate(latest)
