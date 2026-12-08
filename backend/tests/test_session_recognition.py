"""Private advisory recognition and database-filtered live sessions; synthetic fixtures."""

import json
from datetime import timedelta
from unittest import defaultTestLoader
from unittest.mock import patch
from uuid import uuid4

from django.conf import settings
from django.contrib.sessions.models import Session
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import Client, SimpleTestCase, TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from jsonschema import Draft202012Validator, FormatChecker

from access import clock
from access.context import OperationContext
from access.contracts import contract
from access.models import AuditEvent, LoginSession, Scope, User
from access.own_security_services import sessions
from access.session_recognition import recognition

CHROME = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36"
)
FIELDS = ("browser_family", "os_family", "device_type", "ip_address")


def affected_security_regressions():
    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_remember_sessions.RememberSessionTests",
            "tests.test_configuration_increment.ConfigurationToolsTests.test_own_sessions_alias_cas_selective_atomicity_and_current_flush",
            "tests.test_configuration_increment.ConfigurationToolsTests.test_batch_rejects_partial_foreign_targets_stale_new_session_and_replay",
        ]
    )


class RecognitionValidationTests(SimpleTestCase):
    def test_allowlist_precedence_and_advisory_device_labels(self):
        for agent, browser, system, device in (
            (CHROME, "chrome", "windows", "desktop"),
            (CHROME + " Edg/140.0", "edge", "windows", "desktop"),
            (CHROME + " OPR/100.0", "opera", "windows", "desktop"),
            ("Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0", "firefox", "linux", "desktop"),
            (
                "Mozilla/5.0 (Macintosh; Intel Mac OS X) Version/18.0 Safari/605.1",
                "safari",
                "macos",
                "desktop",
            ),
            (
                "Mozilla/5.0 (iPad; CPU OS) Version/18.0 Mobile Safari/605.1",
                "safari",
                "ios",
                "tablet",
            ),
            (
                "Mozilla/5.0 (Linux; Android 15) Chrome/140.0 Mobile Safari/537.36 SamsungBrowser/28.0",
                "samsung_internet",
                "android",
                "mobile",
            ),
            ("Mozilla/5.0 (X11; CrOS x86_64) Chrome/140.0", "chrome", "chromeos", "desktop"),
            ("Mozilla/5.0 (Android 15) Chrome/140.0", "chrome", "android", None),
        ):
            with self.subTest(browser=browser, system=system):
                value = recognition(agent, "172.20.0.2")
                self.assertEqual([value[key] for key in FIELDS[:3]], [browser, system, device])
                self.assertIsNone(value["ip_address"])

    def test_unknown_oversized_control_and_unicode_inputs_do_not_become_metadata(self):
        for agent in (
            None,
            b"Chrome/140",
            "curl/8.0",
            CHROME + "\n",
            CHROME + "\u200e",
            CHROME + "é" * 600,
            CHROME + "x" * 1024,
            "\ud800",
        ):
            with self.subTest(kind=type(agent).__name__):
                self.assertEqual(recognition(agent, None), dict.fromkeys(FIELDS))

    def test_direct_ip_is_explicit_validated_and_has_no_forwarded_input(self):
        self.assertIsNone(recognition(CHROME, "203.0.113.8")["ip_address"])
        self.assertEqual(
            recognition(CHROME, "2001:0db8:0:0::8", direct_ip=True)["ip_address"], "2001:db8::8"
        )
        for address in (
            None,
            "203.0.113.8, 198.51.100.7",
            "192.0.2.1:443",
            "fe80::1%eth0",
            "invalid",
            "127.0.0.1\n",
        ):
            self.assertIsNone(recognition(CHROME, address, direct_ip=True)["ip_address"])


@override_settings(
    ALLOWED_HOSTS=["testserver"],
    PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"],
    ACCESS_SESSION_DIRECT_IP=False,
)
class PrivateSessionRecognitionTests(TransactionTestCase):
    def setUp(self):
        self.scope = Scope.objects.create(name="recognition-synthetic")
        self.user = User.objects.create_user(
            "recognition@tfm.test",
            "Synthetic recognition password 2026!",
            display_name="Reconocimiento sintético",
            scope=self.scope,
            status="active",
        )
        self.other = User.objects.create_user(
            "recognition-other@tfm.test", scope=self.scope, status="active"
        )
        self.context = OperationContext(self.user.pk, self.user.session_epoch, uuid4())

    def login(self, agent=CHROME, **headers):
        client = Client(enforce_csrf_checks=True)
        client.get("/api/v1/auth/csrf")
        response = client.post(
            "/api/v1/auth/login",
            json.dumps(
                {"email": self.user.email, "password": "Synthetic recognition password 2026!"}
            ),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
            HTTP_USER_AGENT=agent,
            **headers,
        )
        self.assertEqual(response.status_code, 200)
        return client, LoginSession.objects.get(pk=client.session.session_key)

    def assert_page(self, response):
        self.assertEqual(response.status_code, 200)
        document = contract()
        Draft202012Validator(
            {"$ref": "#/components/schemas/OwnSessionsPage", "components": document["components"]},
            format_checker=FormatChecker(),
        ).validate(response.json())
        return response.json()

    def record(self, *, user=None, store=True, store_expiry=None, **changes):
        moment = clock.now()
        row = LoginSession.objects.create(
            **{
                "key": uuid4().hex,
                "user": user or self.user,
                "epoch": (user or self.user).session_epoch,
                "started_at": moment,
                "activity_at": moment,
                **changes,
            }
        )
        if store:
            Session.objects.create(
                session_key=row.key,
                session_data="synthetic",
                expire_date=store_expiry or moment + timedelta(days=1),
            )
        return row

    def test_login_capture_is_private_ignores_forwarded_headers_and_alias_preserves_it(self):
        client, row = self.login(
            REMOTE_ADDR="172.20.0.2",
            HTTP_FORWARDED="for=203.0.113.7",
            HTTP_X_FORWARDED_FOR="198.51.100.8",
            HTTP_X_REAL_IP="192.0.2.9",
        )
        self.assertEqual(
            [getattr(row, key) for key in FIELDS], ["chrome", "windows", "desktop", None]
        )
        result = self.assert_page(client.get("/api/v1/auth/sessions"))["results"][0]
        self.assertEqual([result[key] for key in FIELDS], ["chrome", "windows", "desktop", None])
        self.assertIsNone(result["approximate_location"])
        self.assertNotIn(row.key, json.dumps(result))
        self.assertNotIn(CHROME, json.dumps(result))
        audit = json.dumps(list(AuditEvent.objects.values("details", "reason")))
        self.assertNotIn(CHROME, audit)
        self.assertNotIn("172.20.0.2", audit)
        me = client.get("/api/v1/auth/me").json()
        self.assertFalse(set(FIELDS) & me["user"].keys())
        before = LoginSession.objects.values().get(pk=row.pk)
        response = client.patch(
            f"/api/v1/auth/sessions/{row.public_id}",
            json.dumps({"alias": "Mi navegador", "expected_alias": None}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 200)
        after = LoginSession.objects.values().get(pk=row.pk)
        self.assertEqual(
            {key: value for key, value in before.items() if key != "alias"},
            {key: value for key, value in after.items() if key != "alias"},
        )

    @override_settings(ACCESS_SESSION_DIRECT_IP=True)
    def test_direct_mode_uses_peer_only_and_malformed_recognition_does_not_block_login(self):
        _, row = self.login(
            REMOTE_ADDR="2001:0db8::8",
            HTTP_X_FORWARDED_FOR="203.0.113.9",
            HTTP_FORWARDED="for=198.51.100.6",
        )
        self.assertEqual(row.ip_address, "2001:db8::8")
        _, row = self.login(agent=CHROME + "\n", REMOTE_ADDR="not-an-ip")
        self.assertEqual([getattr(row, key) for key in FIELDS], [None] * 4)
        client = Client(enforce_csrf_checks=True)
        client.get("/api/v1/auth/csrf")
        previous = LoginSession.objects.count()
        denied = client.post(
            "/api/v1/auth/login",
            json.dumps({"email": self.user.email, "password": "wrong synthetic password"}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
            HTTP_USER_AGENT=CHROME,
            REMOTE_ADDR="203.0.113.1",
        )
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(LoginSession.objects.count(), previous)

    def test_sql_liveness_before_count_and_page_exact_boundaries_and_current_first(self):
        client, current = self.login()
        moment = clock.now()
        policy = {**settings.POLICY, "session_idle_seconds": 60, "session_absolute_seconds": 600}
        LoginSession.objects.filter(pk=current.pk).update(
            started_at=moment - timedelta(seconds=30), activity_at=moment
        )
        with override_settings(POLICY=policy), patch("access.clock.now", return_value=moment):
            first = self.record()
            second = self.record()
            remembered = self.record(
                remember_me=True,
                started_at=moment - timedelta(days=2),
                activity_at=moment - timedelta(days=2),
                remember_expires_at=moment + timedelta(seconds=20),
            )
            self.record(user=self.other, browser_family="firefox", ip_address="203.0.113.99")
            for _ in range(20):
                self.record(store=False)
            self.record(store_expiry=moment)
            self.record(epoch=99)
            self.record(revoked_at=moment)
            self.record(activity_at=moment - timedelta(seconds=60))
            self.record(started_at=moment - timedelta(seconds=600))
            self.record(remember_me=True, remember_expires_at=moment)
            self.record(remember_me=True, remember_expires_at=None)
            with CaptureQueriesContext(connection) as queries:
                page = self.assert_page(client.get("/api/v1/auth/sessions?page_size=2"))
                captured_sql = [item["sql"] for item in queries]
            self.assertEqual(page["count"], 4)
            self.assertEqual(page["results"][0]["id"], str(current.public_id))
            later = self.assert_page(client.get(page["next"]))
            all_rows = page["results"] + later["results"]
            self.assertEqual(
                {row["id"] for row in all_rows},
                {str(row.public_id) for row in (current, first, second, remembered)},
            )
            counts = [
                statement
                for statement in captured_sql
                if "COUNT(" in statement and "access_loginsession" in statement
            ]
            self.assertEqual(len(counts), 1)
            self.assertIn("EXISTS", counts[0])
            self.assertIn("remember_expires_at", counts[0])
            self.assertNotIn("203.0.113.99", json.dumps(all_rows))
            legacy = next(row for row in all_rows if row["id"] == str(first.public_id))
            self.assertTrue(all(legacy[key] is None for key in FIELDS))
            self.assertEqual(sessions(self.context).count(), 4)


class SessionRecognitionMigrationTests(TransactionTestCase):
    def test_additive_metadata_does_not_reconstruct_or_change_legacy_sessions(self):
        executor = MigrationExecutor(connection)
        latest = executor.loader.graph.leaf_nodes()
        previous = [("access", "0011_public_session_identity")]
        try:
            executor.migrate(previous)
            apps = executor.loader.project_state(previous).apps
            scope = apps.get_model("access", "Scope").objects.create(
                name="recognition-migration-synthetic"
            )
            user = apps.get_model("access", "User").objects.create(
                email="recognition-migration@tfm.test",
                scope_id=scope.pk,
                status="active",
                session_epoch=4,
            )
            model = apps.get_model("access", "LoginSession")
            moment = clock.now()
            for index in range(3):
                model.objects.create(
                    key=f"synthetic-recognition-legacy-{index}",
                    user_id=user.pk,
                    epoch=4,
                    alias="Alias conservado",
                    started_at=moment - timedelta(days=2),
                    activity_at=moment - timedelta(hours=1),
                    remember_me=index == 1,
                    remember_expires_at=moment + timedelta(days=5) if index == 1 else None,
                    revoked_at=moment if index == 2 else None,
                )
            before = list(model.objects.order_by("key").values())
            MigrationExecutor(connection).migrate(latest)
            after = list(LoginSession.objects.order_by("key").values())
            for original, updated in zip(before, after, strict=True):
                self.assertEqual({key: updated[key] for key in original}, original)
                self.assertEqual([updated[key] for key in FIELDS], [None] * 4)
        finally:
            MigrationExecutor(connection).migrate(latest)
