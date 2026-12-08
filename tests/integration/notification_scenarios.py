"""Avisos propios de perfil; ejecutar solo en PostgreSQL aislado y ventana autorizada."""

import uuid
from datetime import timedelta
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from acceptance_fixtures import AcceptanceFixtureMixin
from access import clock
from access.context import OperationContext
from access.models import AuditEvent, Grant, LoginSession, ProfilePhoto, Scope, User
from configuration_scenarios import avatar
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import DatabaseError, connection, transaction
from django.db.migrations.executor import MigrationExecutor
from django.test import TestCase, TransactionTestCase
from django.test.client import BOUNDARY, MULTIPART_CONTENT, encode_multipart
from notifications.models import Notification
from notifications.services import publish_profile_notice


class NotificationAcceptance(AcceptanceFixtureMixin, TestCase):
    def test_unread_filter_finds_old_notice_behind_more_than_sixty_read(self):
        now = clock.now()
        unread = Notification.objects.create(
            owner=self.reader,
            event_id=uuid.uuid4(),
            kind="profile.updated",
            title="QA pendiente antiguo",
            message="Aviso sintético",
            created_at=now - timedelta(days=2),
        )
        Notification.objects.bulk_create(
            [
                Notification(
                    owner=self.reader,
                    event_id=uuid.uuid4(),
                    kind="profile.updated",
                    title=f"QA leído {index}",
                    message="Aviso sintético",
                    created_at=now - timedelta(minutes=index),
                    read_at=now,
                )
                for index in range(65)
            ]
        )
        Notification.objects.create(
            owner=self.outsider,
            event_id=uuid.uuid4(),
            kind="profile.updated",
            title="QA ajeno",
            message="Aviso sintético",
        )
        client = self.new_client(self.reader)
        pending = client.get("/api/v1/notifications", {"read_status": "unread"})
        self.assertEqual(pending.status_code, 200)
        data = pending.json()
        self.assertEqual((data["count"], data["unread_count"]), (1, 1))
        self.assertEqual([row["id"] for row in data["results"]], [str(unread.pk)])
        default = self.notifications(client)
        self.assertEqual((default["count"], default["unread_count"]), (66, 1))
        self.assertNotIn(str(unread.pk), [row["id"] for row in default["results"]])
        explicit = client.get("/api/v1/notifications", {"read_status": "all"})
        self.assertEqual(explicit.json()["results"], default["results"])

    def test_filter_pagination_keeps_status_and_uses_global_unread_count(self):
        now = clock.now()
        Notification.objects.bulk_create(
            [
                Notification(
                    owner=self.reader,
                    event_id=uuid.uuid4(),
                    kind="profile.updated",
                    title="QA paginación",
                    message="Aviso sintético",
                    created_at=now - timedelta(minutes=index),
                    read_at=None if index < 21 else now,
                )
                for index in range(25)
            ]
        )
        client = self.new_client(self.reader)
        for status, count in (("unread", 21), ("all", 25)):
            first = client.get("/api/v1/notifications", {"read_status": status}).json()
            self.assertEqual(
                (first["count"], first["unread_count"], len(first["results"])),
                (count, 21, 20),
            )
            link = urlsplit(first["next"])
            self.assertFalse(link.netloc)
            self.assertEqual(
                parse_qs(link.query), {"read_status": [status], "page": ["2"]}
            )
            second = client.get(first["next"]).json()
            self.assertEqual((second["count"], second["unread_count"]), (count, 21))
            self.assertEqual(
                parse_qs(urlsplit(second["previous"]).query),
                {"read_status": [status], "page": ["1"]},
            )
            self.assertIsNone(second["next"])
        for query in (
            "read_status=read",
            "read_status=",
            "read_status=ALL",
            "read_status=all&read_status=unread",
            "read_status=unread&read_status=unread",
            "page=1&page=2",
            "read_status=unread&page=0",
            "read_status=unread&page_size=100",
        ):
            with self.subTest(query=query):
                self.assertEqual(
                    client.get("/api/v1/notifications?" + query).status_code, 400
                )

    def test_read_removes_pending_but_preserves_all_history_and_new_pending(self):
        client = self.new_client(self.reader)
        for _ in range(2):
            self.assertEqual(self.update_profile(client).status_code, 200)
        original = self.notifications(client)
        notice_id = original["results"][0]["id"]
        self.assertEqual(self.mark(client, notice_id).status_code, 200)
        pending = client.get("/api/v1/notifications", {"read_status": "unread"}).json()
        self.assertEqual((pending["count"], pending["unread_count"]), (1, 1))
        self.assertNotIn(notice_id, [row["id"] for row in pending["results"]])
        self.assertEqual(self.notifications(client)["count"], 2)
        self.assertEqual(self.post(client, "/notifications/read-all").status_code, 200)
        self.assertEqual(
            client.get("/api/v1/notifications", {"read_status": "unread"}).json()[
                "results"
            ],
            [],
        )
        self.assertEqual(self.update_profile(client).status_code, 200)
        fresh = client.get("/api/v1/notifications", {"read_status": "unread"}).json()
        self.assertEqual((fresh["count"], fresh["unread_count"]), (1, 1))
        self.assertEqual(self.notifications(client)["count"], 3)

    def update_profile(self, client, first="Ana", last="Prueba"):
        return self.post(
            client, "/profile", {"first_name": first, "last_name": last}, method="patch"
        )

    def upload(self, client, content=None):
        return client.put(
            "/api/v1/profile/photo",
            encode_multipart(
                BOUNDARY,
                {
                    "photo": SimpleUploadedFile(
                        "qa-original-private.png",
                        content if content is not None else avatar(),
                        "image/png",
                    )
                },
            ),
            content_type=MULTIPART_CONTENT,
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
        )

    def notifications(self, client, page=1):
        response = client.get("/api/v1/notifications", {"page": page})
        self.assertEqual(response.status_code, 200)
        return response.json()

    def mark(self, client, notice_id):
        return self.post(
            client, f"/notifications/{notice_id}", {"is_read": True}, method="patch"
        )

    def test_only_new_successful_profile_events_create_private_notices(self):
        client = self.new_client(self.reader)
        AuditEvent.objects.create(
            actor=self.reader,
            account=self.reader,
            scope=self.scope,
            action="profile.updated",
            outcome="success",
        )
        self.assertEqual(self.notifications(client)["count"], 0)
        for operation, kind in [
            (lambda: self.update_profile(client), "profile.updated"),
            (lambda: self.upload(client), "profile.photo.updated"),
            (
                lambda: self.post(client, "/profile/photo", method="delete"),
                "profile.photo.removed",
            ),
        ]:
            before = self.notifications(client)["count"]
            self.assertIn(operation().status_code, (200, 204))
            notices = self.notifications(client)
            self.assertEqual(notices["count"], before + 1)
            self.assertEqual(notices["unread_count"], before + 1)
            item = notices["results"][0]
            self.assertEqual(item["kind"], kind)
            self.assertEqual(item["target_url"], "/profile")
            self.assertIsNone(item["read_at"])
            self.assertEqual(
                set(item),
                {
                    "id",
                    "kind",
                    "title",
                    "message",
                    "target_url",
                    "created_at",
                    "read_at",
                },
            )
            text = item["title"] + item["message"]
            for marker in (
                self.reader.email,
                "Ana",
                "Prueba",
                self.password,
                "qa-original-private",
                "#token=",
                "csrf",
            ):
                self.assertNotIn(marker, text)
        self.assertEqual(len({item["id"] for item in notices["results"]}), 3)

    def test_owner_isolation_foreign_and_unknown_ids_are_404(self):
        owner = self.new_client(self.reader)
        foreign = self.new_client(self.outsider)
        admin = self.new_client(self.admin)
        self.assertEqual(self.update_profile(owner).status_code, 200)
        initial = self.notifications(owner)
        notice_id = initial["results"][0]["id"]
        for client in (foreign, admin):
            self.assertEqual(self.notifications(client)["count"], 0)
            self.assertEqual(self.mark(client, notice_id).status_code, 404)
            self.assertEqual(self.mark(client, uuid.uuid4()).status_code, 404)
        anonymous = self.new_client()
        self.assertEqual(anonymous.get("/api/v1/notifications").status_code, 403)
        self.assertEqual(self.mark(anonymous, notice_id).status_code, 403)
        self.assertEqual(
            self.post(anonymous, "/notifications/read-all").status_code, 403
        )
        self.assertEqual(self.notifications(owner), initial)

    def test_csrf_strict_read_payloads_and_no_public_creation(self):
        client = self.new_client(self.reader)
        self.assertEqual(self.update_profile(client).status_code, 200)
        initial = self.notifications(client)
        path = f"/notifications/{initial['results'][0]['id']}"
        for body in (
            {},
            {"is_read": False},
            {"is_read": "true"},
            {"is_read": True, "extra": 1},
        ):
            with self.subTest(body=body):
                self.assertEqual(
                    self.post(client, path, body, method="patch").status_code, 400
                )
        self.assertEqual(
            client.patch(
                "/api/v1" + path,
                data='{"is_read":true}',
                content_type="application/json",
            ).status_code,
            403,
        )
        self.assertEqual(
            client.post(
                "/api/v1/notifications/read-all",
                data="{}",
                content_type="application/json",
            ).status_code,
            403,
        )
        for body in ({"is_read": True}, {"ids": []}):
            self.assertEqual(
                self.post(client, "/notifications/read-all", body).status_code, 400
            )
        self.assertEqual(self.post(client, "/notifications").status_code, 405)
        self.assertEqual(self.notifications(client), initial)

    def test_read_one_all_and_new_notice_are_idempotent(self):
        client = self.new_client(self.reader)
        for _ in range(3):
            self.assertEqual(self.update_profile(client).status_code, 200)
        notices = self.notifications(client)
        self.assertEqual((notices["count"], notices["unread_count"]), (3, 3))
        notice_id = notices["results"][0]["id"]
        first = self.mark(client, notice_id)
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.json()["unread_count"], 2)
        self.assertIsNotNone(first.json()["notification"]["read_at"])
        again = self.mark(client, notice_id)
        self.assertEqual(again.status_code, 200)
        self.assertEqual(again.json(), first.json())
        all_read = self.post(client, "/notifications/read-all")
        self.assertEqual(all_read.status_code, 200)
        self.assertEqual(all_read.json(), {"updated_count": 2, "unread_count": 0})
        self.assertEqual(
            self.post(client, "/notifications/read-all").json(),
            {"updated_count": 0, "unread_count": 0},
        )
        old = {
            item["id"]: item["read_at"]
            for item in self.notifications(client)["results"]
        }
        self.assertEqual(
            self.update_profile(client, "Aviso", "Posterior").status_code, 200
        )
        after = self.notifications(client)
        self.assertEqual((after["count"], after["unread_count"]), (4, 1))
        for item in after["results"]:
            if item["id"] in old:
                self.assertEqual(item["read_at"], old[item["id"]])
        self.assertEqual(
            self.post(client, "/notifications/read-all").json(),
            {"updated_count": 1, "unread_count": 0},
        )

    def test_fixed_pagination_global_count_and_descending_date_id(self):
        client = self.new_client(self.reader)
        for _ in range(21):
            self.assertEqual(self.update_profile(client).status_code, 200)
        first = self.notifications(client)
        second = self.notifications(client, 2)
        self.assertEqual(
            (first["count"], first["unread_count"], len(first["results"])), (21, 21, 20)
        )
        self.assertEqual(
            (second["count"], second["unread_count"], len(second["results"])),
            (21, 21, 1),
        )
        self.assertIsNotNone(first["next"])
        self.assertIsNone(second["next"])
        rows = first["results"] + second["results"]
        keys = [(item["created_at"], item["id"]) for item in rows]
        self.assertEqual(keys, sorted(keys, reverse=True))
        self.assertEqual(len({item["id"] for item in rows}), 21)
        self.assertEqual(
            self.mark(client, second["results"][0]["id"]).json()["unread_count"], 20
        )
        self.assertEqual(self.notifications(client)["unread_count"], 20)

    def test_queries_do_not_keep_session_alive_and_revocation_blocks_access(self):
        client = self.new_client(self.reader)
        self.assertEqual(self.update_profile(client).status_code, 200)
        session = LoginSession.objects.get(key=client.session.session_key)
        previous = session.activity_at
        with patch(
            "access.clock.now", return_value=clock.now() + timedelta(seconds=30)
        ):
            self.notifications(client)
            self.notifications(client)
        session.refresh_from_db()
        self.assertEqual(session.activity_at, previous)
        notice_id = self.notifications(client)["results"][0]["id"]
        session.revoked_at = clock.now()
        session.save(update_fields=["revoked_at"])
        self.assertEqual(client.get("/api/v1/notifications").status_code, 403)
        self.assertEqual(self.mark(client, notice_id).status_code, 403)
        self.assertEqual(self.post(client, "/notifications/read-all").status_code, 403)
        fresh = self.new_client(self.reader)
        self.assertEqual(self.notifications(fresh)["unread_count"], 1)

    def test_invalid_operations_and_audit_failure_create_no_notice(self):
        client = self.new_client(self.reader)
        initial_profile = client.get("/api/v1/profile").json()
        self.assertEqual(self.update_profile(client, "", "Prueba").status_code, 400)
        self.assertEqual(self.upload(client, b"not-a-photo").status_code, 400)
        self.assertEqual(self.notifications(client)["count"], 0)
        before_audit = AuditEvent.objects.filter(action__startswith="profile.").count()
        for operation in (
            lambda: self.update_profile(client),
            lambda: self.upload(client),
        ):
            with patch.object(
                AuditEvent.objects, "create", side_effect=DatabaseError("QA rollback")
            ):
                self.assertEqual(operation().status_code, 503)
            self.assertEqual(client.get("/api/v1/profile").json(), initial_profile)
            self.assertFalse(ProfilePhoto.objects.filter(user=self.reader).exists())
            self.assertEqual(self.notifications(client)["count"], 0)
            self.assertEqual(
                AuditEvent.objects.filter(action__startswith="profile.").count(),
                before_audit,
            )

    def test_notice_failure_rolls_back_names_replacement_and_photo_removal(self):
        client = self.new_client(self.reader)
        self.assertEqual(self.upload(client).status_code, 200)
        profile = client.get("/api/v1/profile").json()
        photo = ProfilePhoto.objects.get(user=self.reader)
        notices = self.notifications(client)
        events = list(AuditEvent.objects.filter(action__startswith="profile.").values())
        for operation in (
            lambda: self.update_profile(client),
            lambda: self.upload(client, avatar(color="blue")),
            lambda: self.post(client, "/profile/photo", method="delete"),
        ):
            with patch.object(
                Notification.objects,
                "get_or_create",
                side_effect=DatabaseError("QA notice persistence failure"),
            ):
                self.assertEqual(operation().status_code, 503)
            self.assertEqual(client.get("/api/v1/profile").json(), profile)
            stored = ProfilePhoto.objects.get(user=self.reader)
            self.assertEqual(bytes(stored.content), bytes(photo.content))
            self.assertEqual(stored.updated_at, photo.updated_at)
            self.assertEqual(self.notifications(client), notices)
            self.assertEqual(
                list(AuditEvent.objects.filter(action__startswith="profile.").values()),
                events,
            )

    def test_one_notice_per_event_and_duplicate_publication_preserves_read_state(self):
        client = self.new_client(self.reader)
        self.assertEqual(self.update_profile(client).status_code, 200)
        original = Notification.objects.get(owner=self.reader)
        audit = AuditEvent.objects.get(pk=original.event_id)
        self.assertEqual(audit.actor_id, self.reader.pk)
        self.assertEqual(self.mark(client, original.pk).status_code, 200)
        original.refresh_from_db()
        context = OperationContext(
            self.reader.pk, self.reader.session_epoch, uuid.uuid4()
        )
        with transaction.atomic():
            repeated = publish_profile_notice(
                context, event_id=original.event_id, kind=original.kind
            )
        self.assertEqual(repeated.pk, original.pk)
        self.assertEqual(repeated.read_at, original.read_at)
        self.assertEqual(
            Notification.objects.filter(event_id=original.event_id).count(), 1
        )
        self.assertEqual(self.notifications(client)["unread_count"], 0)


class NotificationMigrationAcceptance(AcceptanceFixtureMixin, TransactionTestCase):
    def test_additive_migration_preserves_access_rows_and_does_not_backfill_notices(
        self,
    ):
        ProfilePhoto.objects.create(user=self.reader, content=avatar("JPEG"))
        AuditEvent.objects.create(
            actor=self.reader,
            account=self.reader,
            scope=self.scope,
            action="profile.update",
            outcome="success",
        )
        models = (User, Grant, Scope, ProfilePhoto, AuditEvent)

        def snapshot():
            return {
                model._meta.label: list(
                    model.objects.order_by(model._meta.pk.name).values(
                        *(
                            [
                                "id",
                                "email",
                                "display_name",
                                "first_name",
                                "last_name",
                                "status",
                                "scope_id",
                                "session_epoch",
                            ]
                            if model is User
                            else []
                        )
                    )
                )
                for model in models
            }

        before = snapshot()
        historical = [("notifications", "0001_persistent_profile_notices")]
        latest = MigrationExecutor(connection).loader.graph.leaf_nodes()
        try:
            MigrationExecutor(connection).migrate([("notifications", None)])
            self.assertEqual(snapshot(), before)
            MigrationExecutor(connection).migrate(historical)
            self.assertEqual(snapshot(), before)
            self.assertEqual(Notification.objects.count(), 0)
        finally:
            MigrationExecutor(connection).migrate(latest)
