"""Initial COM/STC metadata, actor visibility and unchanged effective authority."""

import io
import json
from unittest.mock import patch
from uuid import uuid4

from django.core.management import call_command
from django.db import IntegrityError, connection, transaction
from django.test import Client, TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from jsonschema import Draft202012Validator, FormatChecker

from access import account_services
from access.area_services import configure_areas
from access.authorization import ADMIN_CAPABILITIES, has
from access.context import OperationContext
from access.contracts import contract
from access.errors import AccessError
from access.models import Area, AuditEvent, Grant, LoginSession, Membership, Scope, User
from access.queries import identity_scopes, list_accounts
from access.representations import ProfileSerializer, UserSerializer


@override_settings(ALLOWED_HOSTS=["testserver"])
class AreaTests(TransactionTestCase):
    def test_invitation_initializes_membership_atomically_and_status_preserves_it(self):
        self.configure()
        Membership.objects.filter(user=self.admin).update(role="administrator")
        before = AuditEvent.objects.count()
        account = account_services.create_account(
            self.context,
            email="area-invite@tfm.test",
            scope_id=self.a.pk,
            first_name="Nombre",
            last_name="Sintético",
            delivery=lambda *args: None,
        )
        membership = Membership.objects.get(user=account)
        self.assertEqual(
            (membership.area.code, membership.role, membership.created_by_id),
            ("COM", None, self.admin.pk),
        )
        self.assertEqual(AuditEvent.objects.count(), before + 2)
        self.assertFalse(Grant.objects.filter(user=account).exists())

        def fail(*args):
            raise RuntimeError("Synthetic delivery failure")

        with self.assertRaises(RuntimeError):
            account_services.create_account(
                self.context,
                email="area-rollback@tfm.test",
                scope_id=self.a.pk,
                first_name="Nombre",
                last_name="Sintético",
                delivery=fail,
            )
        self.assertFalse(User.objects.filter(email="area-rollback@tfm.test").exists())
        self.assertEqual(AuditEvent.objects.count(), before + 2)
        for capability in ("accounts.deactivate", "accounts.reactivate"):
            Grant.objects.get_or_create(
                user=self.admin,
                scope=self.a,
                capability=capability,
                defaults={"granted_by": self.admin, "reason": "Synthetic status"},
            )
        account_services.deactivate_account(self.context, account.pk, "Synthetic deactivation")
        account_services.reactivate_account(
            self.context, account.pk, "Synthetic reactivation", delivery=lambda *args: None
        )
        membership.refresh_from_db()
        self.assertIsNone(membership.role)
        self.assertEqual(membership.area.code, "COM")

    def setUp(self):
        self.a = Scope.objects.create(name="area-legacy-a")
        self.b = Scope.objects.create(name="area-legacy-b")
        self.admin = User.objects.create_user(
            "area-admin@tfm.test", display_name="Admin sintético", scope=self.a, status="active"
        )
        self.user = User.objects.create_user(
            "area-user@tfm.test", display_name="Usuario sintético", scope=self.a, status="active"
        )
        self.other = User.objects.create_user(
            "area-other@tfm.test", display_name="Otro sintético", scope=self.b, status="active"
        )
        for scope in (self.a, self.b):
            for capability in ADMIN_CAPABILITIES:
                Grant.objects.create(
                    user=self.admin,
                    scope=scope,
                    capability=capability,
                    delegable=True,
                    granted_by=self.admin,
                    reason="Synthetic area setup",
                )
        self.context = OperationContext(self.admin.pk, self.admin.session_epoch, uuid4())
        self.args = {
            "com_scope_id": self.a.pk,
            "stc_scope_id": self.b.pk,
            "reason": "Synthetic initial mapping",
        }

    def configure(self):
        return configure_areas(self.context, **self.args, apply=True)

    def client_for(self, user):
        client = Client(enforce_csrf_checks=True)
        client.force_login(user)
        LoginSession.objects.create(
            key=client.session.session_key, user=user, epoch=user.session_epoch
        )
        client.get("/api/v1/auth/csrf")
        return client

    def test_dry_run_apply_idempotency_audit_and_existing_data_preserved(self):
        before = list(
            Grant.objects.order_by("pk").values_list("id", "capability", "scope_id", "delegable")
        )
        result = configure_areas(self.context, **self.args)
        self.assertEqual((result["areas_to_create"], result["memberships_to_create"]), (2, 3))
        self.assertEqual(
            (Area.objects.count(), Membership.objects.count(), AuditEvent.objects.count()),
            (0, 0, 0),
        )
        self.configure()
        self.assertEqual(
            (Area.objects.count(), Membership.objects.count(), AuditEvent.objects.count()),
            (2, 3, 5),
        )
        self.assertFalse(Membership.objects.exclude(role=None).exists())
        self.assertFalse(Membership.objects.exclude(created_by=self.admin).exists())
        self.assertEqual(self.configure()["memberships_created"], 0)
        self.assertEqual(AuditEvent.objects.count(), 5)
        self.assertEqual(
            list(
                Grant.objects.order_by("pk").values_list(
                    "id", "capability", "scope_id", "delegable"
                )
            ),
            before,
        )
        self.a.refresh_from_db()
        self.b.refresh_from_db()
        self.user.refresh_from_db()
        self.assertEqual(
            (self.a.name, self.b.name, self.user.scope_id),
            ("area-legacy-a", "area-legacy-b", self.a.pk),
        )
        self.assertFalse(has(self.user, "accounts.read", self.a.pk))
        Membership.objects.filter(user=self.user).update(role="administrator")
        self.assertFalse(has(self.user, "accounts.read", self.a.pk))
        with self.assertRaises(AccessError):
            self.configure()

    def test_command_defaults_to_read_only_and_authority_is_required_in_both_scopes(self):
        call_command(
            "configure_initial_areas",
            com_scope_id=str(self.a.pk),
            stc_scope_id=str(self.b.pk),
            actor_id=str(self.admin.pk),
            reason="Synthetic command review",
            stdout=io.StringIO(),
        )
        self.assertEqual(Area.objects.count(), 0)
        Grant.objects.filter(user=self.admin, scope=self.b, capability="capabilities.grant").update(
            delegable=False
        )
        with self.assertRaises(AccessError) as error:
            self.configure()
        self.assertEqual(error.exception.status, 403)
        self.assertFalse(Area.objects.exists())

    def test_conflicts_and_audit_failure_are_atomic(self):
        with patch("access.area_services.event", side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                self.configure()
        self.assertEqual(
            (Area.objects.count(), Membership.objects.count(), AuditEvent.objects.count()),
            (0, 0, 0),
        )
        Area.objects.create(scope=self.b, code="COM", name="COM")
        with self.assertRaises(AccessError) as error:
            self.configure()
        self.assertEqual(error.exception.status, 409)
        self.assertEqual(Area.objects.count(), 1)
        with self.assertRaises(AccessError):
            configure_areas(
                self.context,
                com_scope_id=self.a.pk,
                stc_scope_id=self.a.pk,
                reason="Synthetic conflict",
            )

    def test_unique_scope_membership_role_constraints(self):
        self.configure()
        area = Area.objects.get(code="COM")
        for values in (
            {"scope": self.a, "code": "OTHER", "name": "Other"},
            {"scope": Scope.objects.create(name="third-synthetic"), "code": "COM", "name": "COM"},
        ):
            with self.assertRaises(IntegrityError), transaction.atomic():
                Area.objects.create(**values)
        with self.assertRaises(IntegrityError), transaction.atomic():
            Membership.objects.create(user=self.user, area=area, created_by=self.admin)
        with self.assertRaises(IntegrityError), transaction.atomic():
            Membership.objects.filter(user=self.user, area=area).update(role="invented")

    def test_me_users_mutations_and_default_serializer_isolate_area_memberships(self):
        self.configure()
        Membership.objects.filter(user=self.admin).update(role="administrator")
        Membership.objects.create(
            user=self.user, area=Area.objects.get(code="STC"), role=None, created_by=self.admin
        )
        Grant.objects.filter(user=self.admin, scope=self.b, capability="accounts.read").delete()
        self.assertEqual(UserSerializer(self.user).data["area_memberships"], [])
        self.assertNotIn("area_memberships", ProfileSerializer(self.user).data)
        client = self.client_for(self.admin)
        response = client.get(f"/api/v1/users/{self.user.pk}")
        self.assertEqual(response.status_code, 200)
        self.assertEqual([m["area"]["code"] for m in response.json()["area_memberships"]], ["COM"])
        document = contract()
        Draft202012Validator(
            {"$ref": "#/components/schemas/User", "components": document["components"]},
            format_checker=FormatChecker(),
        ).validate(response.json())
        Grant.objects.create(
            user=self.admin,
            scope=self.a,
            capability="accounts.update",
            granted_by=self.admin,
            reason="Synthetic mutation",
        )
        response = client.patch(
            f"/api/v1/users/{self.user.pk}",
            json.dumps({"first_name": "Nombre", "last_name": "Sintético"}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual([m["area"]["code"] for m in response.json()["area_memberships"]], ["COM"])
        own = self.client_for(self.user).get("/api/v1/auth/me").json()
        self.assertEqual(
            {m["area"]["code"] for m in own["user"]["area_memberships"]}, {"COM", "STC"}
        )
        self.assertEqual(own["capabilities"], [])
        self.assertEqual(own["scopes"], [{"id": str(self.a.pk), "name": "COM"}])
        self.assertEqual(client.get(f"/api/v1/users/{self.other.pk}").status_code, 404)

    def test_list_prefetch_has_constant_queries_and_keeps_legacy_scope_fallback(self):
        self.configure()
        Membership.objects.filter(user=self.admin).update(role="administrator")
        self.assertFalse(list_accounts(self.context).filter(pk=self.other.pk).exists())
        Membership.objects.create(
            user=self.admin,
            area=Area.objects.get(scope=self.b),
            role="administrator",
            created_by=self.admin,
        )
        with CaptureQueriesContext(connection) as baseline:
            initial = UserSerializer(
                list_accounts(self.context), many=True, context={"actor": self.admin}
            ).data
        self.assertEqual(len(initial), 3)
        for i in range(8):
            user = User.objects.create_user(
                f"area-batch-{i}@tfm.test", display_name="Batch sintético", scope=self.a
            )
            Membership.objects.create(
                user=user, area=Area.objects.get(code="COM"), created_by=self.admin
            )
        with CaptureQueriesContext(connection) as captured:
            values = UserSerializer(
                list_accounts(self.context), many=True, context={"actor": self.admin}
            ).data
        self.assertEqual(len(values), 11)
        self.assertEqual(len(captured), len(baseline))
        self.assertLessEqual(len(captured), 5)
        self.assertEqual(
            sum(
                'FROM "access_membership"' in q["sql"]
                and '"access_membership"."created_at"' in q["sql"]
                for q in captured
            ),
            1,
        )
        fallback = Scope.objects.create(name="legacy-unmapped")
        Grant.objects.create(
            user=self.admin,
            scope=fallback,
            capability="accounts.read",
            granted_by=self.admin,
            reason="Synthetic fallback",
        )
        self.assertIn(
            {"id": fallback.pk, "name": "Área sin configurar"}, list(identity_scopes(self.admin))
        )
        fallback.refresh_from_db()
        self.assertEqual(fallback.name, "legacy-unmapped")
