"""Contract privacy boundaries only; does not certify runtime behavior.

Uses the published contract, never the proposed artifact or replacement DTOs.
Run through unittest after Integración publishes the approved contract119.
"""

import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SPEC = json.loads((ROOT / "contracts/access.openapi.json").read_text("utf-8-sig"))
SCHEMAS = SPEC["components"]["schemas"]
OPERATIONS = {
    ("/auth/access-request-options", "get"): "getPublicAccessRequestOptions",
    ("/auth/access-requests", "post"): "submitAccessRequest",
    ("/auth/access-requests/resend", "post"): "resendAccessRequestVerification",
    ("/auth/access-requests/confirm", "post"): "confirmAccessRequestEmail",
    ("/users/access-request-options", "get"): "getAdministrativeAccessRequestOptions",
    ("/users/access-requests", "get"): "listAdministrativeAccessRequests",
    ("/users/access-requests/{id}", "get"): "getAdministrativeAccessRequest",
    ("/users/access-requests/{id}/approve", "post"): "approveAccessRequest",
    ("/users/access-requests/{id}/reject", "post"): "rejectAccessRequest",
}


class AccessRequestContract(unittest.TestCase):
    def test_nine_operations_preserve_public_and_session_boundary(self):
        actual = {
            (path, method): operation["operationId"]
            for path, methods in SPEC["paths"].items()
            if "access-request" in path
            for method, operation in methods.items()
            if method in {"get", "post", "patch", "put", "delete", "head", "options"}
        }
        self.assertEqual(actual, OPERATIONS)
        for path, method in OPERATIONS:
            operation = SPEC["paths"][path][method]
            with self.subTest(path=path, method=method):
                if path.startswith("/auth/"):
                    self.assertEqual(operation["security"], [])
                else:
                    self.assertTrue(operation.get("security", SPEC.get("security")))
                if method == "post":
                    self.assertTrue(operation["x-csrf-required"])
                    self.assertTrue(
                        any(
                            p["in"] == "header"
                            and p["name"] == "X-CSRFToken"
                            and p.get("required")
                            for p in operation["parameters"]
                        )
                    )

    def test_public_responses_cannot_project_identity_or_request_state(self):
        accepted = SCHEMAS["AcceptedPublicAccessRequest"]
        self.assertFalse(accepted["additionalProperties"])
        self.assertEqual(set(accepted["properties"]), {"status"})
        self.assertEqual(accepted["properties"]["status"]["const"], "accepted")
        area = SCHEMAS["PublicAccessRequestArea"]
        self.assertFalse(area["additionalProperties"])
        self.assertEqual(set(area["properties"]), {"code", "name"})
        self.assertEqual(set(area["properties"]["code"]["enum"]), {"COM", "STC"})
        for path in ("/auth/access-requests", "/auth/access-requests/resend"):
            response = SPEC["paths"][path]["post"]["responses"]["202"]
            self.assertEqual(
                response["content"]["application/json"]["schema"],
                {"$ref": "#/components/schemas/AcceptedPublicAccessRequest"},
            )

    def test_public_input_has_no_role_permission_or_scope_injection(self):
        schema = SCHEMAS["CreatePublicAccessRequest"]
        self.assertFalse(schema["additionalProperties"])
        self.assertEqual(
            set(schema["properties"]),
            {
                "request_id",
                "first_name",
                "last_name",
                "email",
                "area_codes",
                "reason",
            },
        )
        self.assertEqual(set(schema["required"]), set(schema["properties"]))
        self.assertEqual(schema["x-max-combined-name-length"], 150)
        self.assertEqual(schema["properties"]["reason"]["maxLength"], 500)
        areas = schema["properties"]["area_codes"]
        self.assertEqual((areas["minItems"], areas["maxItems"]), (1, 2))
        self.assertTrue(areas["uniqueItems"])
        for path in (
            "/auth/access-requests",
            "/auth/access-requests/resend",
            "/auth/access-requests/confirm",
        ):
            self.assertEqual(
                SPEC["paths"][path]["post"]["x-max-request-body-bytes"], 8192
            )

    def test_confirmation_is_write_only_post_without_account_projection(self):
        confirm = SCHEMAS["ConfirmAccessRequestEmail"]
        self.assertFalse(confirm["additionalProperties"])
        self.assertEqual(set(confirm["properties"]), {"token"})
        token = confirm["properties"]["token"]
        self.assertTrue(token["writeOnly"])
        self.assertEqual((token["minLength"], token["maxLength"]), (32, 512))
        operation = SPEC["paths"]["/auth/access-requests/confirm"]["post"]
        self.assertNotIn("content", operation["responses"]["204"])
        self.assertNotIn("get", SPEC["paths"]["/auth/access-requests/confirm"])

    def test_administrative_list_excludes_reason_and_unverified_states(self):
        summary = SCHEMAS["AccessRequestSummary"]
        self.assertFalse(summary["additionalProperties"])
        self.assertTrue(
            {"first_name", "last_name", "email"}.issubset(summary["required"])
        )
        for field in (
            "reason",
            "decision_reason",
            "token",
            "verification_delivery",
            "account",
        ):
            self.assertNotIn(field, summary["properties"])
        self.assertEqual(
            set(summary["properties"]["status"]["enum"]),
            {"pending_review", "approved", "rejected"},
        )
        self.assertEqual(
            SCHEMAS["AccessRequestPage"]["properties"]["results"]["maxItems"], 20
        )
        detail = SCHEMAS["AdministrativeAccessRequest"]
        self.assertIn("reason", detail["required"])
        for field in ("token", "encrypted_payload", "digest"):
            self.assertNotIn(field, detail["properties"])

    def test_decisions_require_cas_and_operation_uuid_without_implicit_role(self):
        self.assertEqual(
            SPEC["paths"]["/users/access-requests/{id}/approve"]["post"][
                "x-max-request-body-bytes"
            ],
            131072,
        )
        for name in ("ApproveAccessRequest", "RejectAccessRequest"):
            schema = SCHEMAS[name]
            with self.subTest(schema=name):
                self.assertFalse(schema["additionalProperties"])
                self.assertTrue(
                    {"request_id", "expected_revision"}.issubset(schema["required"])
                )
                self.assertEqual(schema["properties"]["request_id"]["format"], "uuid")
                self.assertEqual(
                    schema["properties"]["expected_revision"]["minimum"], 1
                )
                self.assertEqual(schema["properties"]["reason"]["maxLength"], 500)
        assignments = SCHEMAS["ApproveAccessRequest"]["properties"]["area_assignments"]
        self.assertEqual((assignments["minItems"], assignments["maxItems"]), (1, 2))
        self.assertEqual(
            assignments["items"],
            {"$ref": "#/components/schemas/UserInvitationAreaAssignment"},
        )
        self.assertEqual(assignments["x-unique-by"], ["area_id"])

    def test_notification_has_static_destination_and_no_request_identity_fields(self):
        notice = SCHEMAS["Notification"]
        self.assertIn("access_request.received", notice["properties"]["kind"]["enum"])
        self.assertIn(
            {"const": "/users?tab=access-requests"},
            notice["properties"]["target_url"]["anyOf"],
        )
        self.assertFalse(notice["additionalProperties"])
        for field in (
            "email",
            "first_name",
            "last_name",
            "reason",
            "request_id",
            "token",
        ):
            self.assertNotIn(field, notice["properties"])


if __name__ == "__main__":
    unittest.main()
