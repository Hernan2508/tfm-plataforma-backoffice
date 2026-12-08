"""Profile input resolves the common OpenAPI component without a second schema."""

import json
from uuid import uuid4

from django.test import RequestFactory, SimpleTestCase

from access.contracts import operation_schema, validate_input
from access.errors import AccessError


class ProfileContractTests(SimpleTestCase):
    def validate(self, payload):
        request = RequestFactory().patch(
            "/api/v1/profile", json.dumps(payload), content_type="application/json"
        )
        return validate_input(request, operation_schema("updateProfile"))

    def test_required_names_are_trimmed_together(self):
        self.assertEqual(
            self.validate({"first_name": "  Nombre  ", "last_name": " Sintético "}),
            {"first_name": "Nombre", "last_name": "Sintético"},
        )

    def test_unknown_fields_and_invalid_required_visible_name(self):
        for payload in (
            {},
            {"email": "not-editable@tfm.test"},
            {"display_name": " "},
            {"first_name": None},
            {"last_name": "x" * 151},
            {"first_name": "Nombre"},
            {"first_name": "Nombre", "last_name": " "},
            {"first_name": "Nombre", "last_name": "Sintético", "display_name": "Otro"},
        ):
            with self.subTest(fields=tuple(payload)), self.assertRaises(AccessError):
                self.validate(payload)

    def test_invitation_contract_accepts_exclusive_forms_and_rejects_mixes(self):
        base = {"email": "invite@tfm.test", "scope_id": str(uuid4())}
        for identity in (
            {"first_name": "Nombre", "last_name": "Sintético"},
            {"display_name": "Histórico sintético"},
        ):
            payload = {**base, **identity}
            request = RequestFactory().post(
                "/api/v1/users", json.dumps(payload), content_type="application/json"
            )
            self.assertEqual(validate_input(request, operation_schema("createUser")), payload)
        for identity in (
            {"first_name": "Nombre"},
            {"first_name": "Nombre", "last_name": " "},
            {"first_name": "Nombre", "last_name": "Sintético", "display_name": "Otra"},
        ):
            request = RequestFactory().post(
                "/api/v1/users", json.dumps({**base, **identity}), content_type="application/json"
            )
            with self.subTest(keys=tuple(identity)), self.assertRaises(AccessError):
                validate_input(request, operation_schema("createUser"))
