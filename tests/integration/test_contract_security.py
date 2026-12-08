"""Comprobaciones estáticas; no acreditan comportamiento de la aplicación."""

import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SPEC = json.loads(
    (ROOT / "contracts/access.openapi.json").read_text(encoding="utf-8-sig")
)
POLICY = json.loads(
    (ROOT / "contracts/local-access-policy.json").read_text(encoding="utf-8-sig")
)["pending_decisions"]


class ContractSecurity(unittest.TestCase):
    def test_configuration_identity_writes_are_exclusive_and_bounded(self):
        profile = SPEC["components"]["schemas"]["ProfilePatch"]
        self.assertEqual(set(profile["required"]), {"first_name", "last_name"})
        self.assertEqual(set(profile["properties"]), {"first_name", "last_name"})
        self.assertFalse(profile["additionalProperties"])
        self.assertEqual(profile["x-normalized-combined-max-length"], 150)
        for field in profile["properties"].values():
            self.assertEqual((field["minLength"], field["maxLength"]), (1, 150))
        variants = SPEC["paths"]["/users"]["post"]["requestBody"]["content"][
            "application/json"
        ]["schema"]["oneOf"]
        self.assertEqual(len(variants), 2)
        self.assertEqual(
            {frozenset(variant["required"]) for variant in variants},
            {
                frozenset({"email", "scope_id", "first_name", "last_name"}),
                frozenset({"email", "scope_id", "display_name"}),
            },
        )
        for variant in variants:
            self.assertFalse(variant["additionalProperties"])
            self.assertEqual(set(variant["required"]), set(variant["properties"]))

    def test_configuration_scope_names_are_additive_read_only(self):
        me = SPEC["components"]["schemas"]["Me"]
        self.assertNotIn("scopes", me["required"])
        scope = me["properties"]["scopes"]["items"]
        self.assertEqual(set(scope["required"]), {"id", "name"})
        self.assertFalse(scope["additionalProperties"])
        self.assertNotIn("/scopes", SPEC["paths"])

    def test_VT_ARQ_006_docs_contract_has_63_unique_operations(self):
        operations = [
            operation["operationId"]
            for methods in SPEC["paths"].values()
            for method, operation in methods.items()
            if method in ("get", "post", "patch", "put", "delete", "head", "options")
        ]
        self.assertEqual(len(operations), 63)
        self.assertEqual(len(set(operations)), 63)
        self.assertEqual(
            SPEC["components"]["securitySchemes"]["sessionCookie"]["in"], "cookie"
        )
        self.assertEqual(
            SPEC["components"]["securitySchemes"]["sessionCookie"]["name"],
            "tfm_sessionid",
        )

    def test_notifications_have_no_public_creation_or_scope_selector(self):
        expected = {
            "/notifications": ("get", "listNotifications"),
            "/notifications/{notification_id}": ("patch", "markNotificationRead"),
            "/notifications/read-all": ("post", "markAllNotificationsRead"),
        }
        for path, (method, operation_id) in expected.items():
            operation = SPEC["paths"][path][method]
            self.assertEqual(operation["operationId"], operation_id)
            self.assertNotIn("x-required-capability", operation)
            self.assertFalse(
                any(
                    parameter["name"] in ("user_id", "scope_id", "page_size")
                    for parameter in operation.get("parameters", [])
                )
            )
        self.assertNotIn("post", SPEC["paths"]["/notifications"])
        schema = SPEC["components"]["schemas"]["NotificationsPage"]
        self.assertEqual(schema["properties"]["results"]["maxItems"], 20)
        self.assertIn("unread_count", schema["required"])

    def test_PA_ACC_005_invitation_only_not_public_registration(self):
        self.assertEqual(
            SPEC["paths"]["/users"]["post"]["x-required-capability"], "accounts.create"
        )
        self.assertFalse(
            any("register" in path or "signup" in path for path in SPEC["paths"])
        )
        self.assertEqual(
            POLICY["ACC-PEN-001"]["onboarding"], "administrative invitation only"
        )

    def test_PA_ACC_009_CA_ACC_003_csrf_all_mutations(self):
        for path, methods in SPEC["paths"].items():
            for method, op in methods.items():
                if method not in ("post", "patch", "put", "delete"):
                    continue
                with self.subTest(path=path, method=method):
                    self.assertTrue(op.get("x-csrf-required"))
                    self.assertTrue(
                        any(
                            p.get("name") == "X-CSRFToken" and p.get("required")
                            for p in op.get("parameters", [])
                        )
                    )

    def test_PA_ACC_006_CA_ACC_008_email_not_patchable(self):
        schema = SPEC["paths"]["/users/{id}"]["patch"]["requestBody"]["content"][
            "application/json"
        ]["schema"]
        self.assertFalse(schema["additionalProperties"])
        self.assertNotIn("email", schema["properties"])
        self.assertFalse(POLICY["ACC-PEN-005"]["ordinary_email_update"])

    def test_PA_ACC_009_CA_ACC_009_no_secrets_in_response_models(self):
        forbidden = {
            "password",
            "password_hash",
            "token",
            "session_key",
            "cookie",
            "current_password",
        }
        for name in ("User", "Grant", "Me", "AuditEvent", "Master"):
            with self.subTest(schema=name):
                props = SPEC["components"]["schemas"][name]["properties"]
                self.assertFalse(forbidden.intersection(props))
                self.assertFalse(
                    SPEC["components"]["schemas"][name]["additionalProperties"]
                )

    def test_PA_ACC_007_VT_ARQ_004_capabilities_independent(self):
        capabilities = POLICY["ACC-PEN-002"]["capabilities"]
        self.assertEqual(len(capabilities), len(set(capabilities)))
        self.assertIn("accounts.create", capabilities)
        self.assertIn("capabilities.grant", capabilities)
        self.assertIn("masters.read", capabilities)
        self.assertEqual(len(POLICY["ACC-PEN-002"]["scopes"]), 2)
        self.assertEqual(
            SPEC["components"]["schemas"]["Master"]["properties"][
                "available_operations"
            ]["maxItems"],
            0,
        )

    def test_PA_ACC_008_VT_ARQ_002_session_policy(self):
        limits = POLICY["ACC-PEN-004"]
        self.assertGreater(limits["session_idle_seconds"], 0)
        self.assertGreater(
            limits["session_absolute_seconds"], limits["session_idle_seconds"]
        )
        self.assertEqual(POLICY["ACC-PEN-006"]["logout"], "current")
        self.assertTrue(POLICY["ACC-PEN-006"]["simultaneous_sessions"])

    def test_PA_ACC_004_PA_ACC_006_CA_ACC_007_revocation_policy(self):
        for key in (
            "password_change_revokes_all_sessions",
            "password_reset_revokes_all_sessions",
            "invalidate_pending_links",
        ):
            self.assertTrue(POLICY["ACC-PEN-003"][key])
        self.assertTrue(POLICY["ACC-PEN-002"]["last_administrator_protection"])

    def test_PA_ACC_003_CA_ACC_001_uniform_reset_contract(self):
        op = SPEC["paths"]["/auth/password-reset/request"]["post"]
        self.assertIn("202", op["responses"])
        self.assertIn("429", op["responses"])
        self.assertIn("503", op["responses"])
        self.assertIn("Retry-After", op["responses"]["429"]["headers"])

    def test_PA_ACC_005_CA_ACC_004_token_inputs_write_only(self):
        for path in ("/auth/password-reset/confirm", "/auth/invitations/accept"):
            schema = SPEC["paths"][path]["post"]["requestBody"]["content"][
                "application/json"
            ]["schema"]
            self.assertFalse(schema["additionalProperties"])
            for field in ("token", "new_password", "new_password_confirm"):
                self.assertTrue(schema["properties"][field]["writeOnly"])


if __name__ == "__main__":
    unittest.main()
