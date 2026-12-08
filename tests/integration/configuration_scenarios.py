"""Contrato público de Configuración; PostgreSQL aislado por run-postgres.ps1.

Imágenes generadas en memoria, sin originales ni datos operativos.
No ejecutar hasta entrega estable de contrato, dependencias y migración aditiva.
"""

import io
import json
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from urllib.parse import urlsplit

from acceptance_fixtures import AcceptanceFixtureMixin
from access.models import AuditEvent, Grant, Scope, User
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import DatabaseError
from django.test import TestCase, TransactionTestCase
from django.test.client import BOUNDARY, MULTIPART_CONTENT, encode_multipart
from PIL import Image, PngImagePlugin


def avatar(kind="PNG", size=(100, 60), color="green", metadata=False):
    image = Image.new("RGB", size, color)
    options = {}
    if metadata and kind == "PNG":
        info = PngImagePlugin.PngInfo()
        info.add_text("Original", "qa_metadata_private_marker")
        info.add_itxt(
            "XML:com.adobe.xmp", "qa_xmp_private_marker GPSLatitude=0 GPSLongitude=0"
        )
        options["pnginfo"] = info
    if metadata and kind == "JPEG":
        # Orientación 6: izquierda/derecha deben convertirse en arriba/abajo.
        image.paste("red", (0, 0, size[0] // 2, size[1]))
        image.paste("blue", (size[0] // 2, 0, size[0], size[1]))
        exif = Image.Exif()
        exif[274] = 6
        exif[270] = "qa_metadata_private_marker"
        exif[34853] = {1: "N", 2: (0.0, 0.0, 0.0), 3: "E", 4: (0.0, 0.0, 0.0)}
        options.update(exif=exif, icc_profile=b"qa_icc_private_marker")
    target = io.BytesIO()
    image.save(target, format=kind, **options)
    return target.getvalue()


class ConfigurationAcceptance(AcceptanceFixtureMixin, TestCase):
    def upload(self, client, content, extra=None, csrf=True):
        fields = {
            "photo": SimpleUploadedFile("qa-original-private.png", content, "image/png")
        }
        fields.update(extra or {})
        headers = (
            {"HTTP_X_CSRFTOKEN": client.cookies["tfm_csrftoken"].value} if csrf else {}
        )
        return client.put(
            "/api/v1/profile/photo",
            encode_multipart(BOUNDARY, fields),
            content_type=MULTIPART_CONTENT,
            **headers,
        )

    def download(self, client, user=None):
        return client.get(f"/api/v1/users/{(user or self.reader).pk}/photo")

    def test_profile_required_names_derive_identity_and_preserve_history(self):
        client = self.new_client(self.reader)
        original = client.get("/api/v1/profile").json()
        self.assertEqual(original["display_name"], self.reader.display_name)
        self.assertEqual((original["first_name"], original["last_name"]), ("", ""))
        changed = self.post(
            client,
            "/profile",
            {"first_name": " Ana ", "last_name": " Prueba "},
            method="patch",
        )
        self.assertEqual(changed.status_code, 200)
        self.assertEqual(changed.json()["display_name"], "Ana Prueba")
        self.assertEqual(changed.json()["first_name"], "Ana")
        self.assertEqual(changed.json()["last_name"], "Prueba")
        before = client.get("/api/v1/profile").json()
        for body in [
            {},
            {"first_name": "Ana"},
            {"last_name": "Prueba"},
            {"first_name": "", "last_name": ""},
            {"first_name": " ", "last_name": "Prueba"},
            {"first_name": "Ana", "last_name": " "},
            {"first_name": "x" * 75, "last_name": "y" * 75},
            {"first_name": "Ana", "last_name": "Prueba", "display_name": "Ana Prueba"},
            {"display_name": " "},
            {"first_name": "x" * 151},
            {"first_name": None},
            {"email": "otro@acceptance.test"},
            {"status": "inactive"},
            {"scope_id": str(self.other.pk)},
            {"capabilities": []},
            {"is_staff": True},
        ]:
            with self.subTest(fields=list(body)):
                response = self.post(client, "/profile", body, method="patch")
                self.assertEqual(response.status_code, 400)
                self.assertEqual(client.get("/api/v1/profile").json(), before)
        me = client.get("/api/v1/auth/me").json()["user"]
        for field in ("first_name", "last_name", "photo_url", "photo_updated_at"):
            self.assertIn(field, me)
        self.assertEqual(me["display_name"], "Ana Prueba")
        self.reader.refresh_from_db()
        self.assertEqual(self.reader.display_name, "Ana Prueba")

    def test_user_named_and_historical_creation_and_discordant_patch(self):
        client = self.new_client(self.admin)
        common = {"scope_id": str(self.scope.pk)}

        def create(body):
            return self.post(
                client,
                "/users",
                {**common, "email": f"qa-{uuid.uuid4().hex}@acceptance.test", **body},
            )

        named = create({"first_name": " Ana ", "last_name": " Prueba "})
        self.assertEqual(named.status_code, 201)
        self.assertEqual(named.json()["display_name"], "Ana Prueba")
        self.assertEqual(
            (named.json()["first_name"], named.json()["last_name"]), ("Ana", "Prueba")
        )
        historical = create({"display_name": "Identidad histórica sintética"})
        self.assertEqual(historical.status_code, 201)
        self.assertEqual(
            historical.json()["display_name"], "Identidad histórica sintética"
        )
        self.assertEqual(
            (historical.json()["first_name"], historical.json()["last_name"]), ("", "")
        )
        for body in [
            {"first_name": "Ana"},
            {"first_name": "", "last_name": "Prueba"},
            {"first_name": "Ana", "last_name": "Prueba", "display_name": "Ana Prueba"},
            {"first_name": "x" * 75, "last_name": "y" * 75},
        ]:
            with self.subTest(body=body):
                self.assertEqual(create(body).status_code, 400)
        user_id = named.json()["id"]
        before = User.objects.get(pk=user_id).display_name
        discordant = self.post(
            client,
            f"/users/{user_id}",
            {"display_name": "Identidad discordante"},
            method="patch",
        )
        self.assertEqual(discordant.status_code, 400)
        self.assertEqual(User.objects.get(pk=user_id).display_name, before)
        legacy = self.post(
            client,
            f"/users/{historical.json()['id']}",
            {"display_name": "Histórico actualizado"},
            method="patch",
        )
        self.assertEqual(legacy.status_code, 200)

    def test_me_scope_names_only_own_and_active_grants(self):
        permitted = Scope.objects.create(name="QA área concedida")
        retired = Scope.objects.create(name="QA área retirada")
        active = Grant.objects.create(
            user=self.reader,
            scope=permitted,
            capability="accounts.read",
            granted_by=self.admin,
            reason="QA ámbito concedido",
        )
        revoked = Grant.objects.create(
            user=self.reader,
            scope=retired,
            capability="accounts.read",
            granted_by=self.admin,
            reason="QA ámbito retirado",
        )
        client = self.new_client(self.admin)
        response = self.post(
            client,
            f"/capability-grants/{revoked.pk}/revoke",
            {"reason": "Retirada sintética"},
        )
        # La revocación se limita al alcance autorizado del administrador.
        self.assertIn(response.status_code, (403, 404))
        Grant.objects.filter(pk=revoked.pk).update(
            revoked_at=datetime.now(timezone.utc)
        )
        reader = self.new_client(self.reader)
        scopes = reader.get("/api/v1/auth/me").json()["scopes"]
        self.assertEqual(
            {row["id"]: row["name"] for row in scopes},
            {str(self.scope.pk): self.scope.name, str(permitted.pk): permitted.name},
        )
        self.assertNotIn(self.other.name, json.dumps(scopes))
        self.assertNotIn(retired.name, json.dumps(scopes))
        Grant.objects.filter(pk=active.pk).update(revoked_at=datetime.now(timezone.utc))
        self.assertEqual(
            reader.get("/api/v1/auth/me").json()["scopes"],
            [{"id": str(self.scope.pk), "name": self.scope.name}],
        )

    def test_png_jpeg_normalized_oriented_without_original_metadata(self):
        client = self.new_client(self.reader)
        for kind, size, expected in [
            ("PNG", (100, 60), (60, 60)),
            ("JPEG", (800, 400), (256, 256)),
        ]:
            with self.subTest(kind=kind):
                original = avatar(kind, size, metadata=True)
                uploaded = self.upload(client, original)
                self.assertEqual(uploaded.status_code, 200)
                self.assertIsNotNone(uploaded.json()["photo_updated_at"])
                self.assertEqual(
                    urlsplit(uploaded.json()["photo_url"]).path,
                    f"/api/v1/users/{self.reader.pk}/photo",
                )
                response = self.download(client)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response["Content-Type"].split(";")[0], "image/jpeg")
                self.assertIn("no-store", response["Cache-Control"])
                self.assertNotIn("public", response["Cache-Control"])
                self.assertEqual(response["X-Content-Type-Options"], "nosniff")
                self.assertLessEqual(len(response.content), 128 * 1024)
                self.assertNotEqual(response.content, original)
                image = Image.open(io.BytesIO(response.content))
                image.load()
                self.assertEqual(image.size, expected)
                self.assertFalse(image.getexif())
                for key in ("exif", "icc_profile", "xmp", "Original"):
                    self.assertNotIn(key, image.info)
                self.assertNotIn(b"qa_metadata_private_marker", response.content)
                if kind == "JPEG":
                    upper = image.getpixel((128, 64))
                    lower = image.getpixel((128, 192))
                    self.assertGreater(upper[0], upper[2] + 100)
                    self.assertGreater(lower[2], lower[0] + 100)
        events = json.dumps(
            list(
                AuditEvent.objects.filter(account=self.reader).values(
                    "action", "outcome", "reason"
                )
            )
        )
        for marker in (
            "qa-original-private.png",
            "qa_metadata_private_marker",
            "qa_icc_private_marker",
            "data:image",
        ):
            self.assertNotIn(marker, events)

    def test_exact_allowed_image_limits_and_profile_text_lengths(self):
        client = self.new_client(self.reader)
        response = self.post(
            client,
            "/profile",
            {
                "first_name": "y" * 74,
                "last_name": "z" * 75,
            },
            method="patch",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["display_name"]), 150)
        for size in [(4096, 1), (4000, 2000)]:
            with self.subTest(size=size):
                self.assertEqual(
                    self.upload(client, avatar(size=size)).status_code, 200
                )
                normalized = Image.open(io.BytesIO(self.download(client).content))
                self.assertEqual(normalized.size, (min(256, min(size)),) * 2)
        image = Image.new("RGB", (8, 8), "green")

        def padded(length):
            info = PngImagePlugin.PngInfo()
            info.add_text("Padding", "x" * length)
            output = io.BytesIO()
            image.save(output, format="PNG", pnginfo=info)
            return output.getvalue()

        exact = padded(2 * 1024 * 1024 - len(padded(0)))
        self.assertEqual(len(exact), 2 * 1024 * 1024)
        self.assertEqual(self.upload(client, exact).status_code, 200)
        self.assertLessEqual(len(self.download(client).content), 128 * 1024)

    def test_reject_photo_format_size_dimensions_animation_and_extra_fields(self):
        client = self.new_client(self.reader)
        self.assertEqual(self.upload(client, avatar()).status_code, 200)
        before = self.download(client).content
        animated = io.BytesIO()
        Image.new("RGBA", (16, 16), "red").save(
            animated,
            format="PNG",
            save_all=True,
            append_images=[Image.new("RGBA", (16, 16), "blue")],
            duration=100,
        )
        invalid = [
            (b"<svg xmlns='http://www.w3.org/2000/svg'/>", {}),
            (b"<html>qa</html>", {}),
            (avatar("GIF"), {}),
            (avatar()[:20], {}),
            (avatar("JPEG")[:-2], {}),
            (avatar() + b"x" * (2 * 1024 * 1024), {}),
            (avatar(size=(4097, 2)), {}),
            (avatar(size=(3000, 3000)), {}),
            (animated.getvalue(), {}),
            (avatar(), {"email": "reserved@acceptance.test"}),
        ]
        for index, (content, extra) in enumerate(invalid):
            with self.subTest(case=index):
                expected_status = 413 if len(content) > 2 * 1024 * 1024 else 400
                self.assertEqual(
                    self.upload(client, content, extra).status_code, expected_status
                )
                self.assertEqual(self.download(client).content, before)
        duplicate = {
            "photo": [
                SimpleUploadedFile("one.png", avatar()),
                SimpleUploadedFile("two.png", avatar()),
            ]
        }
        response = client.put(
            "/api/v1/profile/photo",
            encode_multipart(BOUNDARY, duplicate),
            content_type=MULTIPART_CONTENT,
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(self.download(client).content, before)

    def test_photo_csrf_private_scope_revocation_and_idempotent_delete(self):
        own = self.new_client(self.reader)
        admin = self.new_client(self.admin)
        outsider = self.new_client(self.outsider)
        self.assertEqual(self.upload(own, avatar(), csrf=False).status_code, 403)
        self.assertEqual(self.upload(own, avatar()).status_code, 200)
        self.assertEqual(self.download(own).status_code, 200)
        self.assertEqual(self.download(admin).status_code, 200)
        self.assertEqual(self.download(outsider).status_code, 404)
        self.assertEqual(self.download(self.new_client()).status_code, 403)
        Grant.objects.filter(user=self.admin, capability="accounts.read").update(
            revoked_at=datetime.now(timezone.utc)
        )
        self.assertEqual(self.download(admin).status_code, 404)
        self.assertEqual(own.delete("/api/v1/profile/photo").status_code, 403)
        for _ in range(2):
            response = own.delete(
                "/api/v1/profile/photo",
                HTTP_X_CSRFTOKEN=own.cookies["tfm_csrftoken"].value,
            )
            self.assertEqual(response.status_code, 204)
        self.assertEqual(self.download(own).status_code, 404)
        self.assertIsNone(own.get("/api/v1/profile").json()["photo_url"])

    def test_photo_replacement_rolls_back_if_audit_cannot_persist(self):
        client = self.new_client(self.reader)
        self.assertEqual(self.upload(client, avatar(color="red")).status_code, 200)
        before = self.download(client).content
        profile = client.get("/api/v1/profile").json()
        with patch(
            "access.models.AuditEvent.objects.create",
            side_effect=DatabaseError("synthetic audit persistence unavailable"),
        ):
            response = self.upload(client, avatar(color="blue"))
        self.assertEqual(response.status_code, 503)
        self.assertEqual(self.download(client).content, before)
        self.assertEqual(
            client.get("/api/v1/profile").json()["photo_updated_at"],
            profile["photo_updated_at"],
        )

    def test_users_summary_is_authorized_filtered_total_before_pagination(self):
        users = [
            User(
                email=f"summary-{uuid.uuid4().hex}@acceptance.test",
                display_name=f"QA Match {i:02}",
                password="!",
                scope=self.scope,
                status=["active", "pending", "inactive"][i % 3],
            )
            for i in range(26)
        ]
        User.objects.bulk_create(users)
        foreign = User.objects.create(
            email=f"summary-foreign-{uuid.uuid4().hex}@acceptance.test",
            display_name="QA Match foreign",
            password="!",
            scope=self.other,
        )
        client = self.new_client(self.admin)
        summary = client.get("/api/v1/users/summary", {"search": "QA Match"})
        self.assertEqual(summary.status_code, 200)
        self.assertEqual(
            summary.json(), {"total": 26, "active": 9, "pending": 9, "inactive": 8}
        )
        listing = client.get("/api/v1/users", {"search": "QA Match"}).json()["results"]
        self.assertLess(len(listing), summary.json()["total"])
        self.assertNotIn(str(foreign.pk), [user["id"] for user in listing])
        self.assertEqual(
            client.get(
                "/api/v1/users/summary",
                {"search": "QA Match", "scope_id": str(self.other.pk)},
            ).json(),
            {"total": 0, "active": 0, "pending": 0, "inactive": 0},
        )

    def test_audit_names_search_and_summary_do_not_reveal_foreign_actor(self):
        self.outsider.display_name = "QA Actor oculto único"
        self.outsider.save(update_fields=["display_name"])
        since = datetime(2026, 1, 2, 4, 59, 59, tzinfo=timezone.utc)
        until = datetime(2026, 1, 3, 5, tzinfo=timezone.utc)
        for when in [since, since + timedelta(seconds=1), until]:
            AuditEvent.objects.create(
                actor=self.outsider,
                account=self.reader,
                scope=self.scope,
                action="qa.config.visibility",
                outcome="conflict",
                occurred_at=when,
            )
        AuditEvent.objects.create(
            actor=self.outsider,
            account=self.outsider,
            scope=self.other,
            action="qa.config.visibility",
            outcome="success",
            occurred_at=since,
        )
        client = self.new_client(self.admin)
        filters = {
            "action": "qa.config.visibility",
            "since": since.isoformat(),
            "until": until.isoformat(),
        }
        listed = client.get("/api/v1/access-events", filters)
        summary = client.get("/api/v1/access-events/summary", filters)
        self.assertEqual((listed.status_code, summary.status_code), (200, 200))
        self.assertEqual(len(listed.json()["results"]), 2)
        for event in listed.json()["results"]:
            self.assertIsNone(event["actor_display_name"])
            self.assertEqual(event["account_display_name"], self.reader.display_name)
        self.assertEqual(summary.json()["total"], 2)
        self.assertEqual(
            summary.json()["by_outcome"], [{"outcome": "conflict", "count": 2}]
        )
        self.assertEqual(
            summary.json()["by_action"],
            [{"action": "qa.config.visibility", "count": 2}],
        )
        self.assertEqual(summary.json()["period"]["time_zone"], "America/Lima")
        self.assertEqual(
            {row["date"]: row["count"] for row in summary.json()["by_day"]},
            {"2026-01-01": 1, "2026-01-02": 1},
        )
        for actor in summary.json()["by_actor"]:
            self.assertIsNone(actor["actor_display_name"])
        for response in (listed, summary):
            for hidden in (
                self.outsider.display_name,
                self.outsider.email,
                self.reader.email,
            ):
                self.assertNotIn(hidden, response.content.decode())
        for route in ("/access-events", "/access-events/summary"):
            response = client.get(
                "/api/v1" + route, {**filters, "search": self.outsider.display_name}
            )
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json().get("total", 0), 0)
            self.assertEqual(response.json().get("results", []), [])
        for invalid in [
            {"since": "2026-01-01", "until": until.isoformat()},
            {"since": until.isoformat(), "until": since.isoformat()},
            {
                "since": since.isoformat(),
                "until": (since + timedelta(days=32)).isoformat(),
            },
        ]:
            self.assertEqual(
                client.get("/api/v1/access-events/summary", invalid).status_code, 400
            )

    def test_audit_actor_top10_totals_and_pagination_are_stable(self):
        when = datetime(2026, 1, 2, 12, tzinfo=timezone.utc)
        people = [
            User(
                id=uuid.uuid4(),
                email=f"actors-{uuid.uuid4().hex}@acceptance.test",
                display_name=f"QA Actor {i}",
                password="!",
                scope=self.scope,
            )
            for i in range(11)
        ]
        User.objects.bulk_create(people)
        events = [
            AuditEvent(
                actor=actor,
                account=self.reader,
                scope=self.scope,
                action="qa.config.ranking",
                occurred_at=when,
            )
            for i, actor in enumerate(people)
            for _ in range(i + 1)
        ]
        AuditEvent.objects.bulk_create(events)
        client = self.new_client(self.admin)
        filters = {
            "action": "qa.config.ranking",
            "since": (when - timedelta(hours=1)).isoformat(),
            "until": (when + timedelta(hours=1)).isoformat(),
        }
        summary = client.get("/api/v1/access-events/summary", filters).json()
        self.assertEqual(summary["total"], 66)
        self.assertTrue(summary["actors_truncated"])
        self.assertEqual(
            [row["count"] for row in summary["by_actor"]], list(range(11, 1, -1))
        )
        self.assertEqual(
            [row["actor_id"] for row in summary["by_actor"]],
            [str(actor.pk) for actor in reversed(people[1:])],
        )
        first = client.get("/api/v1/access-events", filters).json()["results"]
        repeat = client.get("/api/v1/access-events", filters).json()["results"]
        second = client.get("/api/v1/access-events", {**filters, "page": 2}).json()[
            "results"
        ]
        self.assertEqual([row["id"] for row in first], [row["id"] for row in repeat])
        self.assertTrue(
            {row["id"] for row in first}.isdisjoint(row["id"] for row in second)
        )


class ConcurrentPhotoAcceptance(AcceptanceFixtureMixin, TransactionTestCase):
    def test_parallel_replacements_keep_one_complete_photo_and_atomic_audits(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier

        from access.models import ProfilePhoto
        from django.db import connections

        first, second = self.new_client(self.reader), self.new_client(self.reader)

        def upload(client, content):
            body = encode_multipart(
                BOUNDARY,
                {"photo": SimpleUploadedFile("synthetic.png", content, "image/png")},
            )
            return client.put(
                "/api/v1/profile/photo",
                body,
                content_type=MULTIPART_CONTENT,
                HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
            )

        self.assertEqual(upload(first, avatar(color="green")).status_code, 200)
        audits_before = AuditEvent.objects.filter(account=self.reader).count()
        barrier = Barrier(2)

        def replace(client, color):
            try:
                barrier.wait(timeout=10)
                return upload(client, avatar(size=(512, 256), color=color)).status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = [
                pool.submit(replace, first, "red"),
                pool.submit(replace, second, "blue"),
            ]
            self.assertEqual(
                sorted(future.result(timeout=30) for future in results), [200, 200]
            )
        self.assertEqual(ProfilePhoto.objects.filter(user=self.reader).count(), 1)
        response = first.get(f"/api/v1/users/{self.reader.pk}/photo")
        self.assertEqual(response.status_code, 200)
        final = Image.open(io.BytesIO(response.content))
        final.load()
        self.assertEqual(final.size, (256, 256))
        pixel = final.getpixel((128, 128))
        self.assertTrue(
            (pixel[0] > 200 and pixel[2] < 50) or (pixel[2] > 200 and pixel[0] < 50)
        )
        self.assertEqual(
            AuditEvent.objects.filter(account=self.reader).count(), audits_before + 2
        )
