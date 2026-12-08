"""HTTP real. INC001_BASE_URL debe señalar la SPA local con proxy /api.

No usa cuentas existentes ni limpia mensajes/volúmenes. Cada ejecución usa
correos inexistentes aleatorios .test. No imprimir cuerpos ni cookies.
"""

import http.cookiejar
import json
import os
import unittest
import urllib.error
import urllib.parse
import urllib.request
import uuid


class LocalClient:
    def __init__(self, base):
        parsed = urllib.parse.urlparse(base)
        if parsed.scheme != "http" or parsed.hostname not in ("localhost", "127.0.0.1"):
            raise ValueError("Solo HTTP localhost para pruebas sintéticas")
        self.base = base.rstrip("/") + "/api/v1"
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(self.jar)
        )

    def call(self, method, path, data=None, csrf=False):
        headers = {
            "Accept": "application/json",
            "Origin": self.base.split("/api/v1")[0],
        }
        if csrf:
            headers["X-CSRFToken"] = next(
                (c.value for c in self.jar if c.name == "tfm_csrftoken"), ""
            )
        body = None if data is None else json.dumps(data).encode()
        if body is not None:
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(
            self.base + path, data=body, headers=headers, method=method
        )
        try:
            response = self.opener.open(request, timeout=10)
        except urllib.error.HTTPError as error:
            response = error
        content = response.read()
        payload = json.loads(content) if content else None
        return response.status, payload, response.headers


@unittest.skipUnless(
    os.environ.get("INC001_BASE_URL"),
    "INC001_BASE_URL no configurada; servicios pendientes",
)
class AnonymousHTTP(unittest.TestCase):
    def setUp(self):
        self.client = LocalClient(os.environ["INC001_BASE_URL"])
        self.email = "security-" + uuid.uuid4().hex + "@acceptance.test"

    def test_PA_ACC_009_CA_ACC_003_anonymous_mutations_require_csrf(self):
        # Se obtiene cookie pero se omite deliberadamente la cabecera.
        self.assertEqual(self.client.call("GET", "/auth/csrf")[0], 200)
        cases = {
            "/auth/login": {
                "email": self.email,
                "password": "invalid synthetic attempt",
            },
            "/auth/password-reset/request": {"email": self.email},
            "/auth/password-reset/confirm": {
                "token": "invalid",
                "new_password": "invalid synthetic attempt",
                "new_password_confirm": "invalid synthetic attempt",
            },
            "/auth/invitations/accept": {
                "token": "invalid",
                "new_password": "invalid synthetic attempt",
                "new_password_confirm": "invalid synthetic attempt",
            },
            "/auth/logout": {},
        }
        for path, body in cases.items():
            with self.subTest(path=path):
                status, data, _ = self.client.call("POST", path, body)
                self.assertEqual(status, 403)
                self.assertEqual(data["code"], "csrf_failed")
                uuid.UUID(data["correlation_id"])

    def test_PA_ACC_002_VT_ARQ_002_protected_routes_deny_anonymous(self):
        for path in (
            "/auth/me",
            "/users",
            "/capability-grants",
            "/masters",
            "/access-events",
        ):
            with self.subTest(path=path):
                status, data, _ = self.client.call("GET", path)
                self.assertEqual(status, 403)
                self.assertEqual(data["code"], "not_authenticated")

    def test_PA_ACC_003_CA_ACC_001_nonexistent_reset_generic(self):
        self.assertEqual(self.client.call("GET", "/auth/csrf")[0], 200)
        status, data, _ = self.client.call(
            "POST", "/auth/password-reset/request", {"email": self.email}, csrf=True
        )
        self.assertEqual(status, 202)
        self.assertNotIn(self.email, json.dumps(data))
        self.assertFalse(any(c.name == "tfm_sessionid" for c in self.client.jar))

    def test_PA_ACC_009_CA_ACC_004_altered_tokens_rejected(self):
        self.assertEqual(self.client.call("GET", "/auth/csrf")[0], 200)
        for path in ("/auth/password-reset/confirm", "/auth/invitations/accept"):
            with self.subTest(path=path):
                status, data, _ = self.client.call(
                    "POST",
                    path,
                    {
                        "token": uuid.uuid4().hex,
                        "new_password": "synthetic unique " + uuid.uuid4().hex,
                        "new_password_confirm": "deliberately different synthetic value",
                    },
                    csrf=True,
                )
                self.assertEqual(status, 400)
                self.assertIn(data["code"], ("invalid_link", "validation_error"))
                self.assertFalse(
                    any(c.name == "tfm_sessionid" for c in self.client.jar)
                )


if __name__ == "__main__":
    unittest.main()
