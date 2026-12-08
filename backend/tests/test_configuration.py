"""Profile, private photo and real permitted summaries against PostgreSQL."""

import json
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from uuid import uuid4

from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import IntegrityError, connection, transaction
from django.db.migrations.executor import MigrationExecutor
from django.test import Client, TransactionTestCase, override_settings
from django.test.client import BOUNDARY, MULTIPART_CONTENT, encode_multipart
from django.test.utils import CaptureQueriesContext

from access import clock
from access.activity_queries import activity_summary, filtered_activity
from access.context import OperationContext
from access.errors import AccessError
from access.models import (
    Area,
    AuditEvent,
    Grant,
    LoginSession,
    Membership,
    ProfilePhoto,
    Scope,
    User,
)
from access.profile_photos import normalize_photo
from access.profile_services import replace_photo, update_profile
from access.queries import accounts_summary
from tests.test_profile_photos import raster_bytes


@override_settings(
    ALLOWED_HOSTS=["testserver"], PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"]
)
class ConfigurationTests(TransactionTestCase):
    def setUp(self):
        self.a = Scope.objects.create(name="configuration-a")
        self.b = Scope.objects.create(name="configuration-b")
        self.admin = User.objects.create_user(
            "config-admin@tfm.test", display_name="Admin A", status="active", scope=self.a
        )
        self.user = User.objects.create_user(
            "config-user@tfm.test", display_name="Usuario A", status="active", scope=self.a
        )
        self.other = User.objects.create_user(
            "config-other@tfm.test", display_name="Nombre privado B", status="active", scope=self.b
        )
        for capability in ("accounts.read", "audit.read"):
            Grant.objects.create(
                user=self.admin,
                scope=self.a,
                capability=capability,
                granted_by=self.admin,
                reason="Prueba sintética",
            )
        area = Area.objects.create(scope=self.a, code="SYN", name="Synthetic authorization area")
        Membership.objects.create(
            user=self.admin, area=area, role="administrator", created_by=self.admin
        )
        self.context = OperationContext(self.admin.pk, self.admin.session_epoch, uuid4())
        self.client = self.session(self.admin)

    def session(self, user):
        client = Client(enforce_csrf_checks=True)
        client.force_login(user)
        LoginSession.objects.create(
            key=client.session.session_key, user=user, epoch=user.session_epoch
        )
        client.get("/api/v1/auth/csrf")
        return client

    def mutation(self, method, path, data=None, client=None):
        client = client or self.client
        return getattr(client, method)(
            "/api/v1" + path,
            json.dumps(data or {}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
        )

    def upload(self, content=None, client=None, **fields):
        client = client or self.client
        if not fields:
            fields = {"photo": SimpleUploadedFile("synthetic.png", content or raster_bytes())}
        return client.put(
            "/api/v1/profile/photo",
            encode_multipart(BOUNDARY, fields),
            content_type=MULTIPART_CONTENT,
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
        )

    def test_own_profile_requires_no_grant_and_derives_stored_identity(self):
        client = self.session(self.user)
        before = (self.user.pk, self.user.email, self.user.status, self.user.session_epoch)
        response = self.mutation(
            "patch", "/profile", {"first_name": " Nombre ", "last_name": " Sintético "}, client
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["display_name"], "Nombre Sintético")
        self.assertEqual(response.json()["first_name"], "Nombre")
        self.user.refresh_from_db()
        self.assertEqual(
            before, (self.user.pk, self.user.email, self.user.status, self.user.session_epoch)
        )
        response = self.mutation("patch", "/profile", {"first_name": "", "last_name": ""}, client)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(client.get("/api/v1/auth/me").json()["user"]["first_name"], "Nombre")

    def test_profile_overposting_empty_and_invalid_values_are_rejected(self):
        for data in (
            {},
            {"email": "changed@tfm.test"},
            {"status": "inactive"},
            {"scope_id": str(self.b.pk)},
            {"capabilities": []},
            {"photo_url": "https://invalid.test"},
            {"display_name": " "},
            {"first_name": None},
            {"last_name": "x" * 151},
        ):
            with self.subTest(fields=tuple(data)):
                response = self.mutation("patch", "/profile", data)
                self.assertEqual(response.status_code, 400, response.content)
        self.admin.refresh_from_db()
        self.assertEqual(self.admin.display_name, "Admin A")
        self.assertEqual(self.admin.email, "config-admin@tfm.test")

    def test_profile_combined_limit_and_scopes_in_http_identity(self):
        response = self.mutation(
            "patch", "/profile", {"first_name": "a" * 74, "last_name": "b" * 75}
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(len(response.json()["display_name"]), 150)
        response = self.mutation(
            "patch", "/profile", {"first_name": "a" * 75, "last_name": "b" * 75}
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["code"], "validation_error")
        self.assertIn("150", response.json()["message"])
        me = self.client.get("/api/v1/auth/me").json()
        self.assertEqual(
            me["scopes"], [{"id": str(self.a.pk), "name": Area.objects.get(scope=self.a).name}]
        )
        self.assertEqual(len(me["user"]["display_name"]), 150)

    def test_direct_profile_validation_and_rollback_are_effective(self):
        with self.assertRaises(AccessError):
            update_profile(self.context, {"email": "changed@tfm.test"})
        before = AuditEvent.objects.count()
        with patch("access.profile_services.event", side_effect=TypeError("synthetic detail")):
            with self.assertRaises(TypeError):
                update_profile(self.context, {"first_name": "Rollback", "last_name": "Sintético"})
            with self.assertRaises(TypeError):
                replace_photo(self.context, raster_bytes())
        self.admin.refresh_from_db()
        self.assertEqual(self.admin.first_name, "")
        self.assertFalse(ProfilePhoto.objects.exists())
        self.assertEqual(AuditEvent.objects.count(), before)

    def test_private_photo_upload_read_delete_and_headers(self):
        client = self.session(self.user)
        response = self.upload(client=client)
        self.assertEqual(response.status_code, 200, response.content)
        profile = response.json()
        self.assertIsNotNone(profile["photo_updated_at"])
        response = client.get(profile["photo_url"])
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Content-Type"], "image/jpeg")
        self.assertEqual(response["Cache-Control"], "no-store")
        self.assertEqual(response["X-Content-Type-Options"], "nosniff")
        self.assertEqual(self.client.get(profile["photo_url"]).status_code, 200)
        outside = self.session(self.other)
        self.assertEqual(outside.get(profile["photo_url"]).status_code, 404)
        self.assertEqual(Client().get(profile["photo_url"]).status_code, 403)
        for _ in range(2):
            self.assertEqual(
                self.mutation("delete", "/profile/photo", client=client).status_code, 204
            )
        self.assertEqual(client.get(profile["photo_url"]).status_code, 404)
        self.assertFalse(ProfilePhoto.objects.filter(user=self.user).exists())
        self.assertEqual(
            AuditEvent.objects.filter(action="profile.photo.delete", account=self.user).count(), 1
        )

    def test_upload_csrf_session_revocation_and_negative_files(self):
        raw = encode_multipart(BOUNDARY, {"photo": SimpleUploadedFile("bad.svg", b"<svg/>")})
        self.assertEqual(
            self.client.put(
                "/api/v1/profile/photo", raw, content_type=MULTIPART_CONTENT
            ).status_code,
            403,
        )
        self.assertEqual(self.upload(b"<html/>").status_code, 400)
        self.assertEqual(
            self.upload(
                photo=[
                    SimpleUploadedFile("a.png", raster_bytes()),
                    SimpleUploadedFile("b.png", raster_bytes()),
                ]
            ).status_code,
            400,
        )
        User.objects.filter(pk=self.admin.pk).update(session_epoch=self.admin.session_epoch + 1)
        self.assertEqual(self.upload().status_code, 403)
        self.assertFalse(ProfilePhoto.objects.exists())

    def test_photo_authorization_rechecks_current_grants(self):
        response = self.upload(client=self.session(self.user))
        photo_url = response.json()["photo_url"]
        self.assertEqual(self.client.get(photo_url).status_code, 200)
        Grant.objects.filter(user=self.admin, capability="accounts.read").update(
            revoked_at=clock.now()
        )
        self.assertEqual(self.client.get(photo_url).status_code, 404)

    def test_profile_and_photo_gets_do_not_renew_idle_activity(self):
        response = self.upload()
        session = LoginSession.objects.get(key=self.client.session.session_key)
        before = session.activity_at
        self.assertEqual(self.client.get("/api/v1/profile").status_code, 200)
        self.assertEqual(self.client.get(response.json()["photo_url"]).status_code, 200)
        session.refresh_from_db()
        self.assertEqual(session.activity_at, before)

    def test_user_list_uses_scalar_photo_metadata_without_blob_or_n_plus_one(self):
        pixels = normalize_photo(raster_bytes((8, 8)))
        for user in (self.admin, self.user, self.other):
            ProfilePhoto.objects.create(user=user, content=pixels)
        with CaptureQueriesContext(connection) as captured:
            response = self.client.get("/api/v1/users")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertTrue(all(row["photo_url"] for row in response.json()["results"]))
        photo_sql = [item["sql"] for item in captured if "access_profilephoto" in item["sql"]]
        self.assertLessEqual(len(photo_sql), 2)
        self.assertFalse(any('"content"' in sql for sql in photo_sql))

    def test_photo_bytes_are_bounded_by_database_constraint(self):
        for content in (b"", b"x" * (128 * 1024 + 1)):
            with self.subTest(length=len(content)), self.assertRaises(IntegrityError):
                with transaction.atomic():
                    ProfilePhoto.objects.create(user=self.user, content=content)

    def test_users_summary_uses_all_allowed_search_scope_rows(self):
        for index, status in enumerate(("pending", "inactive", "active")):
            User.objects.create_user(
                f"count-{index}@tfm.test",
                display_name="Conteo sintético",
                scope=self.a,
                status=status,
            )
        self.assertEqual(
            accounts_summary(self.context), {"total": 5, "active": 3, "pending": 1, "inactive": 1}
        )
        response = self.client.get("/api/v1/users/summary?search=Conteo&status=active")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json(), {"total": 3, "active": 1, "pending": 1, "inactive": 1})
        self.assertEqual(accounts_summary(self.context, scope_id=self.b.pk)["total"], 0)
        self.assertEqual(self.session(self.user).get("/api/v1/users/summary").status_code, 403)

    def seed_events(self):
        # UTC 04:59 is the previous calendar date in Peru; 05:00 begins the next day.
        start = datetime(2026, 10, 13, 4, 59, tzinfo=timezone.utc)
        self.start, self.end = start, start + timedelta(days=1)
        AuditEvent.objects.create(
            actor=self.user,
            account=self.user,
            scope=self.a,
            action="test.change",
            outcome="success",
            occurred_at=start,
        )
        AuditEvent.objects.create(
            actor=self.admin,
            account=self.user,
            scope=self.a,
            action="test.change",
            outcome="accepted",
            occurred_at=start + timedelta(minutes=1),
        )
        AuditEvent.objects.create(
            actor=self.other,
            scope=self.a,
            action="test.private",
            outcome="denied",
            occurred_at=start + timedelta(minutes=2),
        )
        AuditEvent.objects.create(
            actor=self.other,
            account=self.other,
            scope=self.b,
            action="test.outside",
            outcome="success",
            occurred_at=start,
        )
        AuditEvent.objects.create(
            actor=self.user,
            scope=self.a,
            action="test.end",
            outcome="success",
            occurred_at=self.end,
        )
        return {"since": self.start.isoformat(), "until": self.end.isoformat()}

    def test_activity_summary_range_timezone_total_and_protected_names(self):
        filters = self.seed_events()
        summary = activity_summary(self.context, **filters)
        self.assertEqual(summary["total"], 3)
        self.assertEqual(
            summary["by_day"],
            [{"date": "2026-10-12", "count": 1}, {"date": "2026-10-13", "count": 2}],
        )
        self.assertEqual(summary["period"]["time_zone"], "America/Lima")
        private = next(row for row in summary["by_actor"] if row["actor_id"] == self.other.pk)
        self.assertIsNone(private["actor_display_name"])
        self.assertNotIn("Nombre privado B", json.dumps(summary, default=str))
        self.assertEqual(sum(row["count"] for row in summary["by_outcome"]), 3)

    def test_activity_filters_search_only_authorized_names_and_user_union(self):
        filters = self.seed_events()
        self.assertEqual(activity_summary(self.context, search="Usuario A", **filters)["total"], 2)
        self.assertEqual(
            activity_summary(self.context, user_id=self.user.pk, **filters)["total"], 2
        )
        self.assertEqual(
            activity_summary(self.context, search="Nombre privado B", **filters)["total"], 0
        )
        self.assertEqual(activity_summary(self.context, scope_id=self.b.pk, **filters)["total"], 0)
        self.assertEqual(
            activity_summary(self.context, action="test.change", outcome="accepted", **filters)[
                "total"
            ],
            1,
        )
        self.assertEqual(activity_summary(self.context, user_id=uuid4(), **filters)["total"], 0)

    def test_activity_http_order_and_summary_are_not_page_totals(self):
        filters = self.seed_events()
        from urllib.parse import urlencode

        query = urlencode(filters)
        response = self.client.get("/api/v1/access-events?" + query + "&page_size=1")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["count"], 3)
        self.assertEqual(response.json()["results"][0]["action"], "test.private")
        self.assertIsNone(response.json()["results"][0]["actor_display_name"])
        summary = self.client.get("/api/v1/access-events/summary?" + query).json()
        self.assertEqual(summary["total"], 3)

    def test_summary_default_period_and_actor_top_ten(self):
        now = clock.now()
        for index in range(12):
            user = User.objects.create_user(
                f"actor-{index}@tfm.test",
                display_name=f"Actor {index}",
                scope=self.a,
                status="active",
            )
            AuditEvent.objects.create(
                actor=user,
                scope=self.a,
                action="test.actor",
                outcome="success",
                occurred_at=now - timedelta(minutes=1),
            )
        with patch("access.clock.now", return_value=now):
            summary = activity_summary(self.context)
        self.assertEqual(summary["total"], 12)
        self.assertEqual(len(summary["by_actor"]), 10)
        self.assertTrue(summary["actors_truncated"])
        self.assertEqual(
            datetime.fromisoformat(summary["period"]["until"])
            - datetime.fromisoformat(summary["period"]["since"]),
            timedelta(days=7),
        )

    def test_activity_invalid_periods_and_permissions(self):
        for filters in (
            {"since": "2026-10-13T00:00:00Z"},
            {"since": "bad", "until": "bad"},
            {"since": "2026-10-13T00:00:00", "until": "2026-10-14T00:00:00"},
            {"since": "2026-10-13T00:00:00Z", "until": "2026-10-12T00:00:00Z"},
            {"since": "2026-10-01T00:00:00Z", "until": "2026-11-02T00:00:00Z"},
        ):
            with self.subTest(filters=filters), self.assertRaises(AccessError):
                filtered_activity(self.context, **filters)
        self.assertEqual(
            self.session(self.user).get("/api/v1/access-events/summary").status_code, 403
        )


class ProfileMigrationTests(TransactionTestCase):
    def test_additive_migration_preserves_uuid_name_password_grants_and_history(self):
        old_target = [("access", "0003_recoveryrequest")]
        final_target = [("access", "0004_profile_names_photo")]
        executor = MigrationExecutor(connection)
        current_targets = executor.loader.graph.leaf_nodes()
        executor.migrate(old_target)
        try:
            old_apps = executor.loader.project_state(old_target).apps
            scope = old_apps.get_model("access", "Scope").objects.create(name="migration-synthetic")
            old_user = old_apps.get_model("access", "User").objects.create(
                email="migration@tfm.test",
                display_name="Nombre histórico sin particionar",
                password="!synthetic-unusable",
                scope=scope,
                status="active",
            )
            grant = old_apps.get_model("access", "Grant").objects.create(
                user=old_user,
                scope=scope,
                capability="accounts.read",
                granted_by=old_user,
                reason="Histórico sintético",
            )
            event = old_apps.get_model("access", "AuditEvent").objects.create(
                actor=old_user,
                account=old_user,
                scope=scope,
                action="migration.history",
                outcome="success",
            )
            executor = MigrationExecutor(connection)
            executor.migrate(final_target)
            migrated_user = executor.loader.project_state(final_target).apps.get_model(
                "access", "User"
            )
            user = migrated_user.objects.get(pk=old_user.pk)
            self.assertEqual(user.display_name, "Nombre histórico sin particionar")
            self.assertEqual(user.password, old_user.password)
            self.assertEqual((user.first_name, user.last_name), ("", ""))
            self.assertTrue(Grant.objects.filter(pk=grant.pk, user_id=user.pk).exists())
            self.assertTrue(AuditEvent.objects.filter(pk=event.pk, account_id=user.pk).exists())
            self.assertFalse(ProfilePhoto.objects.exists())
        finally:
            MigrationExecutor(connection).migrate(current_targets)
