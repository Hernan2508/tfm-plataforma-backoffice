"""Fixtures sintéticos compartidos; no contiene clases de pruebas descubribles."""

import json
import secrets
import uuid
from unittest.mock import patch
from django.test import Client
from access.models import Grant, Master, Scope, User

ADMIN = (
    "accounts.read",
    "accounts.create",
    "accounts.reactivate",
    "capabilities.read",
    "capabilities.grant",
    "capabilities.revoke",
)


class AcceptanceFixtureMixin:
    def setUp(self):
        self.password = secrets.token_urlsafe(32)
        self.scope = Scope.objects.create(name="security-" + uuid.uuid4().hex)
        self.other = Scope.objects.create(name="security-" + uuid.uuid4().hex)
        self.admin = self.user("admin", self.scope)
        self.reader = self.user("reader", self.scope)
        self.outsider = self.user("outsider", self.other)
        self.master = Master.objects.create(
            scope=self.scope, name="Maestra sintética seguridad"
        )
        for capability in ADMIN + (
            "accounts.deactivate",
            "accounts.update",
            "accounts.sessions.revoke",
            "audit.read",
        ):
            self.grant(self.admin, capability, delegable=True)

    def user(self, label, scope, status="active"):
        return User.objects.create_user(
            email=f"{label}-{uuid.uuid4().hex}@acceptance.test",
            password=self.password,
            display_name="Perfil sintético " + label,
            scope=scope,
            status=status,
        )

    def grant(self, user, capability, resource=None, delegable=False):
        return Grant.objects.create(
            user=user,
            scope=user.scope,
            resource=resource,
            capability=capability,
            delegable=delegable,
            granted_by=self.admin,
            reason="Fixture de aceptación sintético",
        )

    def new_client(self, user=None):
        client = Client(enforce_csrf_checks=True)
        response = client.get("/api/v1/auth/csrf")
        self.assertEqual(response.status_code, 200)
        if user:
            # Limitador real se prueba por HTTP; estos escenarios no consumen Redis compartido.
            with patch("access.api.limit"):
                response = self.post(
                    client,
                    "/auth/login",
                    {"email": user.email, "password": self.password},
                )
            self.assertEqual(response.status_code, 200)
        return client

    def post(self, client, path, body=None, method="post"):
        return getattr(client, method)(
            "/api/v1" + path,
            data=json.dumps(body or {}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
        )
