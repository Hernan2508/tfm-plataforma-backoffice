"""Optional profile data preserves identity, authorization and historical records."""

import json
from unittest.mock import patch
from uuid import uuid4

from django.db import IntegrityError, connection, transaction
from django.db.migrations.executor import MigrationExecutor
from django.test import Client, SimpleTestCase, TransactionTestCase, override_settings
from jsonschema import Draft202012Validator, FormatChecker

from access.context import OperationContext
from access.contracts import contract
from access.errors import AccessError
from access.models import AuditEvent, Grant, LoginSession, Scope, User
from access.profile_services import update_profile
from access.representations import ProfileSerializer, UserSerializer
from access.validation import profile_changes
from notifications.models import Notification


class OptionalValidationTests(SimpleTestCase):
    def test_optional_bounds_and_explicit_nulls_without_relaxing_names(self):
        names = {"first_name": "Nombre", "last_name": "Sintético"}
        for age in (None, 0, 120):
            result = profile_changes({**names, "age": age, "city": "  Lima  "})
            self.assertEqual((result["age"], result["city"]), (age, "Lima"))
        self.assertIsNone(profile_changes({**names, "city": None})["city"])
        self.assertNotIn("age", profile_changes(names))
        for changes in (
            {**names, "age": value} for value in (-1, 121, True, False, 1.0, 1.5, "20", [], {})
        ):
            with self.subTest(kind=type(changes["age"]).__name__), self.assertRaises(AccessError):
                profile_changes(changes)
        for changes in (
            {**names, "city": ""},
            {**names, "city": " "},
            {**names, "city": "x" * 121},
            {**names, "city": 1},
            {**names, "city": "Li\x00ma"},
            {"first_name": "Incompleto"},
            {**names, "scope_id": str(uuid4())},
        ):
            with self.subTest(fields=tuple(changes)), self.assertRaises(AccessError):
                profile_changes(changes)


@override_settings(
    ALLOWED_HOSTS=["testserver"], PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"]
)
class OptionalProfileTests(TransactionTestCase):
    def setUp(self):
        self.scope = Scope.objects.create(name="profile-optional-synthetic")
        self.user = User.objects.create_user(
            "profile-optional@tfm.test",
            display_name="Histórico sintético",
            scope=self.scope,
            status="active",
        )
        self.context = OperationContext(self.user.pk, self.user.session_epoch, uuid4())
        self.names = {"first_name": "Nombre", "last_name": "Sintético"}
        self.client = Client(enforce_csrf_checks=True)
        self.client.force_login(self.user)
        LoginSession.objects.create(
            key=self.client.session.session_key, user=self.user, epoch=self.user.session_epoch
        )
        self.client.get("/api/v1/auth/csrf")

    def mutation(self, changes, csrf=True):
        headers = {"HTTP_X_CSRFTOKEN": self.client.cookies["tfm_csrftoken"].value} if csrf else {}
        return self.client.patch(
            "/api/v1/profile", json.dumps(changes), content_type="application/json", **headers
        )

    def test_set_omit_clear_and_private_profile_contract(self):
        self.assertEqual((self.user.age, self.user.city), (None, None))
        response = self.mutation({**self.names, "age": 0, "city": "  Lima  "})
        self.assertEqual(response.status_code, 200)
        self.assertEqual((response.json()["age"], response.json()["city"]), (0, "Lima"))
        document = contract()
        Draft202012Validator(
            {"$ref": "#/components/schemas/Profile", "components": document["components"]},
            format_checker=FormatChecker(),
        ).validate(response.json())
        updated = update_profile(self.context, self.names)
        self.assertEqual((updated.age, updated.city), (0, "Lima"))
        response = self.mutation({**self.names, "age": None, "city": None})
        self.assertEqual(response.status_code, 200)
        self.assertEqual((response.json()["age"], response.json()["city"]), (None, None))
        self.assertNotIn("age", UserSerializer(updated).data)
        self.assertNotIn("city", UserSerializer(updated).data)
        self.assertEqual(Grant.objects.count(), 0)

    def test_invalid_input_csrf_revocation_and_rollback_preserve_data(self):
        update_profile(self.context, {**self.names, "age": 25, "city": "Lima"})
        for changes in (
            {**self.names, "age": -1},
            {**self.names, "age": True},
            {**self.names, "age": 1.0},
            {**self.names, "city": " "},
            {"last_name": "Incompleto"},
            {**self.names, "scope_id": str(uuid4())},
        ):
            self.assertEqual(self.mutation(changes).status_code, 400)
        self.assertEqual(self.mutation({**self.names, "age": 26}, csrf=False).status_code, 403)
        notices = Notification.objects.count()
        with patch("access.profile_services.publish_profile_notice", side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                update_profile(self.context, {**self.names, "age": 26, "city": None})
        self.user.refresh_from_db()
        self.assertEqual((self.user.age, self.user.city), (25, "Lima"))
        self.assertEqual(Notification.objects.count(), notices)
        self.user.session_epoch += 1
        self.user.save(update_fields=["session_epoch"])
        with self.assertRaises(AccessError):
            update_profile(self.context, {**self.names, "age": 26})

    def test_database_age_bound_and_public_schema_docs(self):
        for age in (-1, 121):
            with self.assertRaises(IntegrityError), transaction.atomic():
                User.objects.filter(pk=self.user.pk).update(age=age)
        self.user.refresh_from_db()
        self.assertIsNone(ProfileSerializer(self.user).data["age"])
        response = self.client.get("/api/schema/")
        self.assertEqual(response.status_code, 200)
        self.assertIn("age", response.json()["components"]["schemas"]["Profile"]["required"])


class OptionalProfileMigrationTests(TransactionTestCase):
    def test_additive_migration_preserves_existing_identity_grants_and_audit(self):
        executor = MigrationExecutor(connection)
        current = executor.loader.graph.leaf_nodes()
        old = [("access", "0004_profile_names_photo")]
        executor.migrate(old)
        try:
            apps = executor.loader.project_state(old).apps
            scope = apps.get_model("access", "Scope").objects.create(
                name="optional-migration-synthetic"
            )
            user = apps.get_model("access", "User").objects.create(
                email="optional-migration@tfm.test",
                display_name="Legado sintético",
                first_name="Legado",
                last_name="Sintético",
                scope=scope,
                status="active",
                password="!synthetic-unusable",
            )
            grant = apps.get_model("access", "Grant").objects.create(
                user=user,
                scope=scope,
                capability="accounts.read",
                granted_by=user,
                reason="Synthetic preservation",
            )
            audit = apps.get_model("access", "AuditEvent").objects.create(
                actor=user, account=user, scope=scope, action="profile.history", outcome="success"
            )
            MigrationExecutor(connection).migrate(current)
            result = User.objects.get(pk=user.pk)
            self.assertEqual((result.age, result.city), (None, None))
            self.assertEqual(
                (
                    result.display_name,
                    result.first_name,
                    result.last_name,
                    result.password,
                    result.scope_id,
                ),
                (user.display_name, user.first_name, user.last_name, user.password, user.scope_id),
            )
            self.assertTrue(Grant.objects.filter(pk=grant.pk, user_id=result.pk).exists())
            self.assertTrue(AuditEvent.objects.filter(pk=audit.pk, actor_id=result.pk).exists())
        finally:
            MigrationExecutor(connection).migrate(current)
