"""Actual URL bindings compared against the unchanged public contract."""

import re
import uuid

from django.conf import settings
from django.test import SimpleTestCase
from django.urls import resolve

from access.api import OPERATIONS, contract
from access.models import Grant, User
from access.urls import urlpatterns
from maestras.urls import urlpatterns as master_patterns
from notifications.urls import urlpatterns as notification_patterns
from operations.urls import urlpatterns as operation_patterns
from workloads.urls import urlpatterns as workload_patterns


class AccessRouteContractTests(SimpleTestCase):
    def test_domain_bounds_and_capability_policy_match_contract(self):
        operations = {
            operation["operationId"]: operation
            for methods in contract()["paths"].values()
            for operation in methods.values()
        }
        create = operations["createUser"]["requestBody"]["content"]["application/json"]["schema"]
        legacy = next(
            branch for branch in create["oneOf"] if "display_name" in branch["properties"]
        )
        grant = operations["grantCapability"]["requestBody"]["content"]["application/json"][
            "schema"
        ]
        self.assertEqual(
            legacy["properties"]["display_name"]["maxLength"],
            User._meta.get_field("display_name").max_length,
        )
        self.assertEqual(
            grant["properties"]["reason"]["maxLength"], Grant._meta.get_field("reason").max_length
        )
        self.assertEqual(
            set(grant["properties"]["capability"]["enum"]), set(settings.POLICY["capabilities"])
        )

    def test_explicit_routes_methods_and_operations_match_openapi(self):
        actual = {}
        for pattern in [
            *urlpatterns,
            *notification_patterns,
            *master_patterns,
            *operation_patterns,
            *workload_patterns,
        ]:
            route = "/" + re.sub(r"<uuid:(\w+)>", r"{\1}", str(pattern.pattern))
            actual[route] = pattern.callback.access_operations
        actual["/ready"] = resolve("/ready").func.access_operations
        expected = {
            route: {
                method: operation["operationId"]
                for method, operation in methods.items()
                if method in {"get", "post", "patch", "put", "delete", "head", "options"}
            }
            for route, methods in contract()["paths"].items()
        }
        self.assertEqual(actual, expected)
        operation_ids = {operation for methods in actual.values() for operation in methods.values()}
        self.assertEqual(operation_ids, set(OPERATIONS))
        self.assertEqual(len(operation_ids), 134)

    def test_each_contract_path_resolves_under_api_v1(self):
        for route, methods in contract()["paths"].items():
            concrete = re.sub(r"\{\w+\}", str(uuid.uuid4()), route)
            match = resolve(concrete if route == "/ready" else "/api/v1" + concrete)
            self.assertEqual(
                match.func.access_operations,
                {method: operation["operationId"] for method, operation in methods.items()},
            )

    def test_anonymous_and_authenticated_operations_preserve_contract(self):
        for methods in contract()["paths"].values():
            for operation in methods.values():
                security = operation.get("security", contract().get("security", []))
                self.assertEqual(OPERATIONS[operation["operationId"]].authenticated, bool(security))
