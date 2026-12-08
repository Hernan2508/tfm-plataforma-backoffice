"""Executable examples of permitted and rejected backend dependencies."""

from pathlib import Path

from django.test import SimpleTestCase

from tools.dependency_boundaries import (
    check_boundaries,
    cross_module_violations,
    protected_module,
    violations,
)


class DependencyBoundaryTests(SimpleTestCase):
    def test_permission_catalog_uses_public_master_registration_query(self):
        self.assertFalse(
            cross_module_violations(
                "from maestras.public import operational_permission_resources",
                "access.permission_catalog",
            )
        )
        self.assertTrue(
            cross_module_violations(
                "from maestras.models import Maestra", "access.permission_catalog"
            )
        )

    def test_notification_publication_projection_is_the_only_master_read_exception(self):
        self.assertFalse(
            cross_module_violations(
                "from maestras.public import publication_notice_contexts", "notifications.queries"
            )
        )
        for source in (
            "from maestras.public import own_work_responsibilities",
            "from maestras import public",
            "import maestras.public",
            "from maestras.models import Version",
        ):
            self.assertTrue(cross_module_violations(source, "notifications.queries"))

    def test_master_domain_uses_public_interfaces_and_rejects_http(self):
        self.assertFalse(
            cross_module_violations(
                "from access.queries import user_summary\nfrom notifications.services import publish_master_notice",
                "maestras.publication_services",
            )
        )
        for source in (
            "from access.models import Grant",
            "from access.api import endpoint",
            "from notifications.models import Notification",
        ):
            self.assertTrue(cross_module_violations(source, "maestras.draft_services"))
        self.assertTrue(violations("from .write_api import change_row", "maestras.draft_services"))
        self.assertTrue(
            violations("def run(request): return request.body", "maestras.import_services")
        )

    def test_domain_dependencies_and_explicit_context_are_allowed(self):
        self.assertEqual(
            violations(
                "from .models import User\nfrom .context import OperationContext\ndef run(context):\n    return context.session_epoch\n"
            ),
            [],
        )
        self.assertFalse(protected_module(Path("session_services.py")))
        self.assertTrue(protected_module(Path("future_services.py")))
        self.assertEqual(violations("def render(message): return message.body"), [])

    def test_http_dependencies_and_aliases_are_rejected(self):
        for source in (
            "from . import api as adapter",
            "from access.api import deliver",
            "import django.http as http",
            "from django.http import HttpRequest as R",
            "from rest_framework.request import Request",
            "def run(request): pass",
            "def run(request): return request.GET",
            "def run(request): return request.session",
            "import importlib as loader\nloader.import_module('access.api')",
            "__import__('django.http')",
            "from .http_helpers import page",
        ):
            with self.subTest(source=source):
                self.assertTrue(violations(source))

    def test_actual_domain_sources_respect_boundaries(self):
        self.assertTrue(check_boundaries(Path(__file__).resolve().parents[1]))

    def test_notification_boundary_uses_public_services_and_access_context(self):
        self.assertFalse(
            cross_module_violations(
                "from notifications.services import publish_profile_notice",
                "access.profile_services",
            )
        )
        self.assertFalse(
            cross_module_violations(
                "from access.context import resolve_actor", "notifications.services"
            )
        )
        self.assertTrue(
            cross_module_violations(
                "from notifications.models import Notification", "access.profile_services"
            )
        )
        self.assertTrue(
            cross_module_violations(
                "from notifications.services import Notification", "access.profile_services"
            )
        )
        self.assertTrue(
            cross_module_violations("from access.models import User", "notifications.services")
        )
        self.assertTrue(violations("from .api import list_notifications", "notifications.services"))
