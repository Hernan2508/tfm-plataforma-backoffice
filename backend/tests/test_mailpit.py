import json
import os
import uuid
from urllib.parse import urlencode
from urllib.request import urlopen

from django.test import TransactionTestCase, override_settings

from access.mail import deliver, process_mail_once
from access.models import AuditEvent, Scope, User
from access.tokens import issue_link


@override_settings(EMAIL_BACKEND="django.core.mail.backends.smtp.EmailBackend")
class MailpitIntegrationTests(TransactionTestCase):
    def test_durable_encrypted_delivery_captured_by_mailpit(self):
        smtp_port = os.getenv("INC001_TEST_MAILPIT_SMTP_PORT")
        http_port = os.getenv("INC001_TEST_MAILPIT_HTTP_PORT")
        self.assertEqual(bool(smtp_port), bool(http_port), "Provide both QA Mailpit ports")
        host = "127.0.0.1" if smtp_port else "mailpit"
        smtp_port = int(smtp_port or 1025)
        http_port = int(http_port or 8025)
        self.assertTrue(all(1 <= port <= 65535 for port in (smtp_port, http_port)))
        scope = Scope.objects.create(name="mailpit-test")
        recipient = "backend-" + uuid.uuid4().hex + "@tfm.test"
        user = User.objects.create_user(
            recipient, display_name="Prueba SMTP sintética", scope=scope
        )
        token = issue_link(user, "invitation")
        delivery = deliver(user, "invitation", token)
        self.assertNotIn(token.encode(), bytes(delivery.encrypted_payload))
        self.assertEqual(delivery.status, "pending")
        with override_settings(EMAIL_HOST=host, EMAIL_PORT=smtp_port):
            self.assertTrue(process_mail_once())
        delivery.refresh_from_db()
        self.assertEqual(delivery.status, "captured")
        self.assertEqual(bytes(delivery.encrypted_payload), b"")
        self.assertTrue(
            AuditEvent.objects.filter(
                account=user, action="mail.invitation", outcome="captured"
            ).exists()
        )
        query = urlencode({"query": f"to:{recipient}"})
        with urlopen(f"http://{host}:{http_port}/api/v1/search?{query}", timeout=5) as response:
            messages = json.load(response)["messages"]
        self.assertTrue(
            any(
                any(address["Address"] == recipient for address in message["To"])
                for message in messages
            )
        )
        # Captured synthetic message retained; never clear shared Mailpit.
