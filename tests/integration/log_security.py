import contextlib
import io
import logging
import secrets
from unittest.mock import patch
import redis
from django.conf import settings
from django.db import DatabaseError
from django.test import TestCase
from acceptance_fixtures import AcceptanceFixtureMixin
from access.mail import deliver, process_mail_once
from access.models import MailDelivery


class ErrorLogSafety(AcceptanceFixtureMixin, TestCase):
    def test_SEG_ACC_004_CA_ACC_009_smtp_redis_errors_redacted(self):
        secret = secrets.token_urlsafe(48)
        token = secrets.token_urlsafe(48)
        client = self.new_client()
        captured = io.StringIO()
        handler = logging.StreamHandler(captured)
        logger = logging.getLogger()
        logger.addHandler(handler)
        try:
            with (
                contextlib.redirect_stdout(captured),
                contextlib.redirect_stderr(captured),
            ):
                with patch(
                    "access.rate_limits.redis.Redis.from_url",
                    side_effect=redis.ConnectionError(secret),
                ):
                    failed = self.post(
                        client,
                        "/auth/login",
                        {"email": self.reader.email, "password": self.password},
                    )
                    self.assertEqual(failed.status_code, 503)
                with patch("access.api.dispatch", side_effect=RuntimeError(secret)):
                    unexpected = client.get("/api/v1/auth/me")
                    self.assertEqual(unexpected.status_code, 503)
                with patch("access.api.dispatch", side_effect=DatabaseError(secret)):
                    persistence = client.get("/api/v1/auth/me")
                    self.assertEqual(persistence.status_code, 503)
                deliver(self.reader, "reset", token)
                with patch(
                    "access.mail.send_mail",
                    side_effect=RuntimeError(secret + token),
                ):
                    self.assertTrue(process_mail_once())
        finally:
            logger.removeHandler(handler)
        content = (
            captured.getvalue()
            + failed.content.decode()
            + unexpected.content.decode()
            + persistence.content.decode()
        )
        needles = [
            secret,
            token,
            self.password,
            self.reader.password,
            settings.SECRET_KEY,
            settings.DATABASES["default"]["PASSWORD"],
        ]
        needles.extend(cookie.value for cookie in client.cookies.values())
        self.assertFalse(
            any(value and value in content for value in needles),
            "Secreto detectado en salida/error aislado; valores omitidos",
        )
        self.assertEqual(
            MailDelivery.objects.get(user=self.reader).error_code, "smtp_unavailable"
        )
