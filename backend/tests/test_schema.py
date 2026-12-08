"""Local docs use the sole versioned contract without granting business data access."""

import json
from pathlib import Path
from unittest.mock import patch

from django.conf import settings
from django.test import Client, SimpleTestCase, override_settings


@override_settings(ALLOWED_HOSTS=["testserver"])
class SchemaDocumentTests(SimpleTestCase):
    def setUp(self):
        self.client = Client(enforce_csrf_checks=True)

    def test_schema_is_exact_contract_bytes_for_anonymous_reader(self):
        document = Path(settings.OPENAPI_PATH).read_bytes()
        response = self.client.get("/api/schema/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, document)
        self.assertEqual(response["Content-Type"], "application/json")
        self.assertEqual(response["Cache-Control"], "no-store")
        self.assertEqual(response["X-Content-Type-Options"], "nosniff")
        self.assertNotIn(settings.SESSION_COOKIE_NAME, response.cookies)
        self.assertNotIn(settings.CSRF_COOKIE_NAME, response.cookies)
        schema = json.loads(document.decode("utf-8-sig"))
        operations = [
            operation for methods in schema["paths"].values() for operation in methods.values()
        ]
        self.assertEqual(len(operations), 126)
        self.assertEqual(
            schema["components"]["securitySchemes"]["sessionCookie"]["name"], "tfm_sessionid"
        )
        for methods in schema["paths"].values():
            for method, operation in methods.items():
                if operation["operationId"] in {
                    "previewMasterConflicts",
                    "createMasterImportDiagnosticsReportJob",
                }:
                    self.assertTrue(operation.get("security", schema.get("security")))
                    continue  # Actual CSRF rejection is covered by the new real HTTP focal.
                if method in {"post", "patch", "put", "delete"}:
                    self.assertTrue(
                        operation.get("x-csrf-required")
                        or any(
                            parameter.get("in") == "header"
                            and parameter.get("name") == "X-CSRFToken"
                            and parameter.get("required") is True
                            for parameter in operation.get("parameters", [])
                        )
                    )
        self.assertNotIn(b"<script", response.content)

    def test_schema_rejects_non_get_methods_without_touching_business_data(self):
        token = self.client.get("/api/v1/auth/csrf").json()["csrf_token"]
        for method in ("post", "put", "patch", "delete", "head", "options"):
            response = getattr(self.client, method)("/api/schema/", HTTP_X_CSRFTOKEN=token)
            self.assertEqual(response.status_code, 405)
            self.assertEqual(response["Allow"], "GET")

    def test_missing_schema_is_sanitized_even_in_debug(self):
        with (
            override_settings(DEBUG=True),
            patch("access.contracts.Path.read_bytes", side_effect=OSError("private-path-secret")),
        ):
            response = self.client.get("/api/schema/")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["code"], "service_unavailable")
        self.assertNotIn(b"private-path-secret", response.content)

    def test_schema_does_not_accept_a_user_selected_file(self):
        expected = Path(settings.OPENAPI_PATH).read_bytes()
        response = self.client.get("/api/schema/?path=private-file&scope_id=untrusted")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, expected)
