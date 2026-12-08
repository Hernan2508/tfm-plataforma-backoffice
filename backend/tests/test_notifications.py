"""Persistent owned notices, atomic publication, concurrency and additive migration."""

import json
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from unittest.mock import patch
from uuid import uuid4

from django.db import close_old_connections, connection, transaction
from django.db.migrations.executor import MigrationExecutor
from django.test import Client, TransactionTestCase, override_settings
from jsonschema import Draft202012Validator, FormatChecker

from access import clock
from access.context import OperationContext, resolve_actor
from access.contracts import contract
from access.models import AuditEvent, Grant, LoginSession, ProfilePhoto, Scope, User
from access.profile_photos import normalize_photo
from access.profile_services import delete_photo, replace_photo, update_profile
from notifications.models import Notification
from notifications.queries import inbox_snapshot
from notifications.services import mark_all_read, mark_read, publish_profile_notice
from tests.test_profile_photos import raster_bytes


@override_settings(ALLOWED_HOSTS=["testserver"])
class NotificationTests(TransactionTestCase):
    def setUp(self):
        self.scope = Scope.objects.create(name="notice-synthetic")
        self.user = User.objects.create_user(
            "notice-owner@tfm.test",
            display_name="Histórico sintético",
            scope=self.scope,
            status="active",
        )
        self.other = User.objects.create_user(
            "notice-other@tfm.test",
            display_name="Otra sintética",
            scope=self.scope,
            status="active",
        )
        self.context = OperationContext(self.user.pk, self.user.session_epoch, uuid4())
        self.other_context = OperationContext(self.other.pk, self.other.session_epoch, uuid4())
        self.client = self.session(self.user)

    def session(self, user):
        client = Client(enforce_csrf_checks=True)
        client.force_login(user)
        LoginSession.objects.create(
            key=client.session.session_key, user=user, epoch=user.session_epoch
        )
        client.get("/api/v1/auth/csrf")
        return client

    def publish(self, context=None, event_id=None, kind="profile.updated"):
        with transaction.atomic():
            return publish_profile_notice(
                context or self.context, event_id=event_id or uuid4(), kind=kind
            )

    def mutation(self, method, route, data, client=None):
        client = client or self.client
        return getattr(client, method)(
            "/api/v1" + route,
            json.dumps(data),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
        )

    def validate(self, schema, payload):
        document = contract()
        Draft202012Validator(
            {"$ref": "#/components/schemas/" + schema, "components": document["components"]},
            format_checker=FormatChecker(),
        ).validate(payload)

    def test_profile_mutations_publish_static_owned_notices_with_their_audit(self):
        update_profile(self.context, {"first_name": "Nombre", "last_name": "Sintético"})
        replace_photo(self.context, raster_bytes((8, 8)))
        delete_photo(self.context)
        delete_photo(self.context)
        self.assertEqual(Notification.objects.count(), 3)
        self.assertEqual(
            set(Notification.objects.values_list("kind", flat=True)),
            {"profile.updated", "profile.photo.updated", "profile.photo.removed"},
        )
        for notice in Notification.objects.all():
            self.assertEqual(notice.owner_id, self.user.pk)
            self.assertEqual(notice.target_url, "/profile")
            self.assertTrue(
                AuditEvent.objects.filter(pk=notice.event_id, account=self.user).exists()
            )
            self.assertNotIn(self.user.email, notice.message)
            self.assertNotIn("Nombre", notice.message)

    def test_publication_requires_transaction_and_deduplicates_event_identity(self):
        event_id = uuid4()
        with self.assertRaises(RuntimeError):
            publish_profile_notice(self.context, event_id=event_id, kind="profile.updated")
        first = self.publish(event_id=event_id)
        second = self.publish(event_id=event_id)
        self.assertEqual(first.pk, second.pk)
        self.assertEqual(Notification.objects.count(), 1)
        with self.assertRaises(RuntimeError):
            self.publish(self.other_context, event_id)
        self.assertEqual(Notification.objects.count(), 1)

    def test_error_after_notice_insert_rolls_back_profile_audit_and_notice(self):
        original = publish_profile_notice

        def failure(*args, **kwargs):
            original(*args, **kwargs)
            raise TypeError("synthetic-internal-failure")

        with patch("access.profile_services.publish_profile_notice", side_effect=failure):
            with self.assertRaises(TypeError):
                update_profile(self.context, {"first_name": "Nuevo", "last_name": "Sintético"})
            with self.assertRaises(TypeError):
                replace_photo(self.context, raster_bytes((8, 8)))
        self.user.refresh_from_db()
        self.assertEqual(self.user.display_name, "Histórico sintético")
        self.assertFalse(ProfilePhoto.objects.exists())
        self.assertFalse(AuditEvent.objects.exists())
        self.assertFalse(Notification.objects.exists())

    def test_invalid_profile_and_missing_photo_do_not_produce_notices(self):
        response = self.mutation("patch", "/profile", {"first_name": " "})
        self.assertEqual(response.status_code, 400)
        delete_photo(self.context)
        self.assertFalse(Notification.objects.exists())

    def test_private_pagination_order_totals_and_dto(self):
        now = clock.now()
        with patch("notifications.services.clock.now", return_value=now):
            own = [self.publish() for _ in range(23)]
            self.publish(self.other_context)
        # DateTimeField defaults retain their callable; set the tie explicitly in fixtures.
        Notification.objects.filter(pk__in=[notice.pk for notice in own]).update(created_at=now)
        response = self.client.get("/api/v1/notifications")
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        self.validate("NotificationsPage", body)
        self.assertEqual((body["count"], body["unread_count"], len(body["results"])), (23, 23, 20))
        self.assertEqual(
            [row["id"] for row in body["results"]],
            [str(n.pk) for n in sorted(own, key=lambda n: n.pk, reverse=True)[:20]],
        )
        second = self.client.get(body["next"]).json()
        self.assertEqual(len(second["results"]), 3)
        self.assertEqual(second["unread_count"], 23)
        self.assertNotIn("owner_id", body["results"][0])
        self.assertNotIn("event_id", body["results"][0])
        for query in ("page=0", "page=bad", "page_size=100", "owner_id=" + str(self.other.pk)):
            self.assertEqual(self.client.get("/api/v1/notifications?" + query).status_code, 400)

    def test_read_one_persists_is_idempotent_and_does_not_delete_history(self):
        notice = self.publish()
        route = "/notifications/" + str(notice.pk)
        first = self.mutation("patch", route, {"is_read": True})
        self.assertEqual(first.status_code, 200, first.content)
        self.validate("NotificationReadResult", first.json())
        second = self.mutation("patch", route, {"is_read": True})
        self.assertEqual(
            second.json()["notification"]["read_at"], first.json()["notification"]["read_at"]
        )
        self.assertEqual(
            self.session(self.user).get("/api/v1/notifications").json()["unread_count"], 0
        )
        self.assertEqual(Notification.objects.count(), 1)

    def test_unread_filter_finds_old_notices_beyond_first_sixty_and_preserves_links(self):
        notices = [self.publish() for _ in range(85)]
        old_ids = [notice.pk for notice in notices[:25]]
        Notification.objects.filter(owner=self.user).exclude(pk__in=old_ids).update(
            read_at=clock.now()
        )
        self.publish(self.other_context)
        response = self.client.get("/api/v1/notifications?read_status=unread")
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        self.assertEqual((body["count"], body["unread_count"], len(body["results"])), (25, 25, 20))
        self.assertTrue(all(item["read_at"] is None for item in body["results"]))
        self.assertIn("read_status=unread", body["next"])
        second = self.client.get(body["next"]).json()
        self.assertEqual(len(second["results"]), 5)
        self.assertIn("read_status=unread", second["previous"])
        self.mutation("patch", "/notifications/" + body["results"][0]["id"], {"is_read": True})
        self.assertEqual(
            self.client.get("/api/v1/notifications?read_status=unread").json()["count"], 24
        )
        self.mutation("post", "/notifications/read-all", {})
        empty = self.client.get("/api/v1/notifications?read_status=unread").json()
        self.assertEqual((empty["count"], empty["unread_count"], empty["results"]), (0, 0, []))
        self.assertEqual(self.client.get("/api/v1/notifications").json()["count"], 85)

    def test_read_status_invalid_and_duplicate_queries_are_rejected(self):
        for query in (
            "read_status=read",
            "read_status=",
            "read_status=all&read_status=unread",
            "page=1&page=2",
        ):
            with self.subTest(query=query):
                self.assertEqual(self.client.get("/api/v1/notifications?" + query).status_code, 400)

    def test_unknown_and_other_owner_are_404_even_in_same_scope(self):
        notice = self.publish(self.other_context)
        for identifier in (notice.pk, uuid4()):
            response = self.mutation(
                "patch", "/notifications/" + str(identifier), {"is_read": True}
            )
            self.assertEqual(response.status_code, 404)
        self.assertEqual(self.client.get("/api/v1/notifications").json()["count"], 0)

    def test_csrf_overposting_anonymous_revoked_and_inactive_are_denied(self):
        notice = self.publish()
        route = "/api/v1/notifications/" + str(notice.pk)
        self.assertEqual(
            self.client.patch(
                route, '{"is_read":true}', content_type="application/json"
            ).status_code,
            403,
        )
        self.assertEqual(Client().get("/api/v1/notifications").status_code, 403)
        for data in ({"is_read": False}, {"is_read": True, "owner_id": str(self.other.pk)}, {}):
            self.assertEqual(
                self.mutation("patch", route.removeprefix("/api/v1"), data).status_code, 400
            )
        self.assertEqual(
            self.mutation(
                "post", "/notifications/read-all", {"owner_id": str(self.other.pk)}
            ).status_code,
            400,
        )
        User.objects.filter(pk=self.user.pk).update(session_epoch=1)
        self.assertEqual(self.client.get("/api/v1/notifications").status_code, 403)
        self.user.refresh_from_db()
        current = self.session(self.user)
        User.objects.filter(pk=self.user.pk).update(status="inactive")
        self.assertEqual(current.get("/api/v1/notifications").status_code, 403)
        notice.refresh_from_db()
        self.assertIsNone(notice.read_at)

    def test_read_all_is_owned_idempotent_and_new_notice_remains_unread(self):
        for _ in range(3):
            self.publish()
        other = self.publish(self.other_context)
        result = self.mutation("post", "/notifications/read-all", {})
        self.assertEqual(result.status_code, 200, result.content)
        self.validate("NotificationsReadAllResult", result.json())
        self.assertEqual(result.json(), {"updated_count": 3, "unread_count": 0})
        self.assertEqual(mark_all_read(self.context), {"updated_count": 0, "unread_count": 0})
        self.publish()
        self.assertEqual(inbox_snapshot(self.context, 1)[2], 1)
        other.refresh_from_db()
        self.assertIsNone(other.read_at)

    def test_queries_do_not_renew_idle_session_activity(self):
        self.publish()
        session = LoginSession.objects.get(key=self.client.session.session_key)
        before = session.activity_at
        self.client.get("/api/v1/notifications")
        session.refresh_from_db()
        self.assertEqual(before, session.activity_at)

    def test_concurrent_mark_one_is_idempotent(self):
        notice = self.publish()

        def run():
            close_old_connections()
            try:
                return mark_read(self.context, notice.pk)[0].read_at
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: run(), range(2)))
        self.assertEqual(results[0], results[1])
        self.assertEqual(Notification.objects.count(), 1)

    def test_read_all_serializes_with_new_publication_without_marking_future_notice(self):
        self.publish()
        locked, publication_started = Event(), Event()

        def reader():
            close_old_connections()
            try:
                with transaction.atomic():
                    resolve_actor(self.context, for_update=True)
                    locked.set()
                    if not publication_started.wait(5):
                        raise RuntimeError("Publication did not start")
                    return mark_all_read(self.context)
            finally:
                close_old_connections()

        def publisher():
            close_old_connections()
            try:
                if not locked.wait(5):
                    raise RuntimeError("Reader did not lock")
                publication_started.set()
                return self.publish().pk
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            read_result, published = pool.submit(reader), pool.submit(publisher)
            self.assertEqual(
                read_result.result(timeout=10), {"updated_count": 1, "unread_count": 0}
            )
            new_id = published.result(timeout=10)
        self.assertIsNone(Notification.objects.get(pk=new_id).read_at)
        self.assertEqual(inbox_snapshot(self.context, 1)[2], 1)


class NotificationMigrationTests(TransactionTestCase):
    def test_initial_notification_migration_preserves_existing_access_rows_without_backfill(self):
        scope = Scope.objects.create(name="notice-migration-synthetic")
        user = User.objects.create_user(
            "notice-migration@tfm.test", display_name="Legado sintético", scope=scope
        )
        audit = AuditEvent.objects.create(
            account=user, scope=scope, action="profile.update", outcome="success"
        )
        before = (user.pk, user.password, user.display_name)
        grant = Grant.objects.create(
            user=user,
            scope=scope,
            capability="accounts.read",
            granted_by=user,
            reason="Histórico sintético",
        )
        pixels = normalize_photo(raster_bytes((8, 8)))
        ProfilePhoto.objects.create(user=user, content=pixels)
        session = LoginSession.objects.create(key=uuid4().hex, user=user, epoch=user.session_epoch)
        final = [("notifications", "0001_persistent_profile_notices")]
        current = MigrationExecutor(connection).loader.graph.leaf_nodes()
        MigrationExecutor(connection).migrate([("notifications", None)])
        try:
            MigrationExecutor(connection).migrate(final)
            user.refresh_from_db()
            self.assertEqual((user.pk, user.password, user.display_name), before)
            self.assertTrue(AuditEvent.objects.filter(pk=audit.pk).exists())
            self.assertTrue(Grant.objects.filter(pk=grant.pk, user=user).exists())
            self.assertEqual(bytes(ProfilePhoto.objects.get(user=user).content), pixels)
            self.assertTrue(LoginSession.objects.filter(pk=session.pk, user=user).exists())
            self.assertFalse(Notification.objects.exists())
        finally:
            MigrationExecutor(connection).migrate(current)
