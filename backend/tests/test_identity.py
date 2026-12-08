"""Mandatory explicit identity, historical compatibility and scoped labels."""

import json
from unittest.mock import patch
from uuid import uuid4

from django.db import connection
from django.test import Client, SimpleTestCase, TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext

from access import account_services, clock, queries
from access.context import OperationContext
from access.errors import AccessError
from access.mail import deliver
from access.models import Area, AuditEvent, Grant, LoginSession, Master, Membership, Scope, User
from access.profile_services import update_profile
from access.representations import ProfileSerializer
from access.validation import identity_names


class IdentityValidationTests(SimpleTestCase):
    def test_trim_and_exact_combination_limit(self):
        identity = identity_names(" " + "a" * 74 + " ", "b" * 75)
        self.assertEqual(len(identity["display_name"]), 150)
        self.assertEqual(identity["first_name"], "a" * 74)

    def test_missing_blank_type_and_excess_lengths_are_controlled(self):
        for first, last in (
            ("", "Apellido"),
            ("Nombre", " "),
            (None, "Apellido"),
            ("a" * 151, "b"),
            ("a" * 75, "b" * 75),
        ):
            with (
                self.subTest(lengths=(len(str(first)), len(str(last)))),
                self.assertRaises(AccessError) as error,
            ):
                identity_names(first, last)
            self.assertEqual(
                (error.exception.code, error.exception.status), ("validation_error", 400)
            )


@override_settings(ALLOWED_HOSTS=["testserver"])
class IdentityUseCaseTests(TransactionTestCase):
    def setUp(self):
        self.a = Scope.objects.create(name="identity-a")
        self.b = Scope.objects.create(name="identity-b")
        self.c = Scope.objects.create(name="identity-hidden")
        self.actor = User.objects.create_user(
            "identity-admin@tfm.test", display_name="Histórico admin", scope=self.a, status="active"
        )
        self.target = User.objects.create_user(
            "identity-user@tfm.test", display_name="Texto histórico", scope=self.a, status="active"
        )
        for capability in ("accounts.create", "accounts.update", "accounts.read", "audit.read"):
            Grant.objects.create(
                user=self.actor,
                scope=self.a,
                capability=capability,
                granted_by=self.actor,
                reason="Prueba sintética",
            )
        area = Area.objects.create(scope=self.a, code="SYN", name=self.a.name)
        Membership.objects.create(
            user=self.actor, area=area, role="administrator", created_by=self.actor
        )
        self.context = OperationContext(self.actor.pk, self.actor.session_epoch, uuid4())

    def test_legacy_read_is_not_derived_or_written_and_profile_save_is_consistent(self):
        self.target.first_name, self.target.last_name = "Anterior", "Sintético"
        self.target.save(update_fields=["first_name", "last_name"])
        self.assertEqual(ProfileSerializer(self.target).data["display_name"], "Texto histórico")
        context = OperationContext(self.target.pk, self.target.session_epoch, uuid4())
        saved = update_profile(context, {"first_name": " Nombre ", "last_name": " Sintético "})
        self.assertEqual(saved.display_name, "Nombre Sintético")
        self.assertEqual(
            queries.get_account(self.context, saved.pk, "accounts.read").display_name,
            saved.display_name,
        )
        self.assertTrue(
            queries.list_accounts(self.context, search="Nombre Sintético")
            .filter(pk=saved.pk)
            .exists()
        )
        event = queries.list_access_events(self.context).get(action="profile.update", account=saved)
        self.assertEqual(event.account_display_name, "Nombre Sintético")

    def test_new_and_legacy_invites_preserve_pending_state_without_grants(self):
        for email, identity in (
            ("identity-new@tfm.test", {"first_name": "Nombre", "last_name": "Sintético"}),
            ("identity-old@tfm.test", {"display_name": "Etiqueta histórica"}),
        ):
            account = account_services.create_account(
                self.context, email=email, scope_id=self.a.pk, delivery=deliver, **identity
            )
            self.assertEqual(account.status, "pending")
            self.assertFalse(account.has_usable_password())
            self.assertFalse(Grant.objects.filter(user=account).exists())
            self.assertEqual(
                account.display_name,
                "Nombre Sintético" if "first_name" in identity else "Etiqueta histórica",
            )

    def test_direct_invite_rejects_mixed_missing_and_null_names_without_creating_account(self):
        for identity in (
            {"first_name": "Nombre"},
            {"first_name": None, "last_name": None},
            {"first_name": "Nombre", "last_name": "Sintético", "display_name": "Otra"},
        ):
            with self.subTest(keys=tuple(identity)), self.assertRaises(AccessError):
                account_services.create_account(
                    self.context,
                    email="identity-invalid@tfm.test",
                    scope_id=self.a.pk,
                    delivery=deliver,
                    **identity,
                )
        self.assertFalse(User.objects.filter(email="identity-invalid@tfm.test").exists())

    def test_administrator_cannot_diverge_completed_names_but_can_edit_incomplete_identity(self):
        account_services.update_account(
            self.context, self.target.pk, display_name="Histórico corregido"
        )
        self.target.first_name, self.target.last_name = "Nombre", "Sintético"
        self.target.save(update_fields=["first_name", "last_name"])
        with self.assertRaises(AccessError) as error:
            account_services.update_account(
                self.context, self.target.pk, display_name="Discordante"
            )
        self.assertIn("nombres y apellidos juntos", error.exception.message)
        self.target.refresh_from_db()
        self.assertEqual(self.target.display_name, "Histórico corregido")
        result = account_services.update_account(
            self.context, self.target.pk, display_name="Nombre Sintético"
        )
        self.assertEqual(result.display_name, "Nombre Sintético")

    def test_admin_updates_both_names_and_preserves_unrelated_fields_with_atomic_audit(self):
        before = (
            self.target.email,
            self.target.password,
            self.target.scope_id,
            self.target.status,
            self.target.session_epoch,
        )
        saved = account_services.update_account(
            self.context, self.target.pk, first_name="  Nuevo ", last_name=" Sintético  "
        )
        saved.refresh_from_db()
        self.assertEqual(
            (saved.first_name, saved.last_name, saved.display_name),
            ("Nuevo", "Sintético", "Nuevo Sintético"),
        )
        self.assertEqual(
            (saved.email, saved.password, saved.scope_id, saved.status, saved.session_epoch), before
        )
        audit = AuditEvent.objects.get(action="updateUser", outcome="success", account=saved)
        self.assertEqual(
            (audit.actor_id, audit.scope_id, audit.correlation_id, audit.reason),
            (self.actor.pk, self.a.pk, self.context.correlation_id, ""),
        )
        with patch("access.account_services.event", side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                account_services.update_account(
                    self.context, saved.pk, first_name="Rollback", last_name="Sintético"
                )
        saved.refresh_from_db()
        self.assertEqual(saved.first_name, "Nuevo")
        self.assertEqual(
            AuditEvent.objects.filter(action="updateUser", outcome="success").count(), 1
        )

    def test_admin_identity_rejects_pairs_mixtures_bounds_self_and_unauthorized_targets(self):
        for changes in (
            {},
            {"first_name": "Solo"},
            {"last_name": "Solo"},
            {"first_name": None, "last_name": "A"},
            {"first_name": " ", "last_name": "A"},
            {"first_name": "a" * 151, "last_name": "A"},
            {"first_name": "a" * 75, "last_name": "b" * 75},
            {"first_name": "N", "last_name": "A", "display_name": "Otra"},
            {"first_name": "N", "last_name": "A", "age": 20},
        ):
            with self.subTest(keys=tuple(changes)), self.assertRaises(AccessError) as error:
                account_services.update_account(self.context, self.target.pk, **changes)
            self.assertEqual(error.exception.status, 400)
        with self.assertRaises(AccessError) as error:
            account_services.update_account(
                self.context, self.actor.pk, first_name="N", last_name="A"
            )
        self.assertEqual(error.exception.status, 403)
        foreign = User.objects.create_user(
            "identity-foreign@tfm.test",
            display_name="Extranjero sintético",
            scope=self.b,
            status="active",
        )
        for context, target in (
            (self.context, foreign.pk),
            (OperationContext(self.target.pk, self.target.session_epoch, uuid4()), self.actor.pk),
        ):
            with self.assertRaises(AccessError) as error:
                account_services.update_account(context, target, first_name="N", last_name="A")
            self.assertEqual(error.exception.status, 404)
        self.target.refresh_from_db()
        self.assertEqual(
            (self.target.first_name, self.target.last_name, self.target.display_name),
            ("", "", "Texto histórico"),
        )

    def test_admin_identity_http_contract_persists_names_and_rejects_overposting(self):
        client = Client(enforce_csrf_checks=True)
        client.force_login(self.actor)
        LoginSession.objects.create(
            key=client.session.session_key, user=self.actor, epoch=self.actor.session_epoch
        )
        client.get("/api/v1/auth/csrf")
        route = f"/api/v1/users/{self.target.pk}"
        headers = {"HTTP_X_CSRFTOKEN": client.cookies["tfm_csrftoken"].value}
        response = client.patch(
            route,
            json.dumps({"first_name": " a ", "last_name": "b" * 148}),
            content_type="application/json",
            **headers,
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["display_name"], "a " + "b" * 148)
        self.target.refresh_from_db()
        self.assertEqual(self.target.first_name, "a")
        canonical = response.json()["display_name"]
        self.assertEqual(
            client.patch(
                route,
                json.dumps({"display_name": canonical}),
                content_type="application/json",
                **headers,
            ).status_code,
            200,
        )
        self.assertEqual(
            client.patch(
                route,
                json.dumps({"display_name": "Discordante"}),
                content_type="application/json",
                **headers,
            ).status_code,
            400,
        )
        for changes in (
            {"first_name": "N"},
            {"first_name": "N", "last_name": "A", "display_name": "Otra"},
            {"first_name": "N", "last_name": "A", "scope_id": str(self.b.pk)},
        ):
            self.assertEqual(
                client.patch(
                    route, json.dumps(changes), content_type="application/json", **headers
                ).status_code,
                400,
            )
        self.assertEqual(
            client.patch(
                route,
                json.dumps({"first_name": "N", "last_name": "A"}),
                content_type="application/json",
            ).status_code,
            403,
        )

    def test_account_status_flows_preserve_names_after_admin_edit(self):
        for capability in ("accounts.deactivate", "accounts.reactivate"):
            Grant.objects.create(
                user=self.actor,
                scope=self.a,
                capability=capability,
                granted_by=self.actor,
                reason="Synthetic status regression",
            )
        saved = account_services.update_account(
            self.context, self.target.pk, first_name="Nombre", last_name="Sintético"
        )
        account_services.deactivate_account(self.context, saved.pk, "Synthetic deactivation")
        saved.refresh_from_db()
        self.assertEqual(
            (saved.first_name, saved.last_name, saved.display_name, saved.status),
            ("Nombre", "Sintético", "Nombre Sintético", "inactive"),
        )
        account_services.reactivate_account(
            self.context, saved.pk, "Synthetic reactivation", delivery=lambda *args: None
        )
        saved.refresh_from_db()
        self.assertEqual(
            (saved.first_name, saved.last_name, saved.display_name, saved.status),
            ("Nombre", "Sintético", "Nombre Sintético", "pending"),
        )

    def test_scopes_include_resource_grants_omit_hidden_and_recheck_revocation_in_one_query(self):
        master = Master.objects.create(scope=self.b, name="Recurso sintético")
        grant = Grant.objects.create(
            user=self.actor,
            scope=self.b,
            resource=master,
            capability="masters.read",
            granted_by=self.actor,
            reason="Prueba sintética",
        )
        with CaptureQueriesContext(connection) as captured:
            scopes = list(queries.identity_scopes(self.actor))
        self.assertEqual(len(captured), 1)
        self.assertEqual({row["id"] for row in scopes}, {self.a.pk, self.b.pk})
        grant.revoked_at = clock.now()
        grant.save(update_fields=["revoked_at"])
        self.assertEqual(
            list(queries.identity_scopes(self.actor)), [{"id": self.a.pk, "name": self.a.name}]
        )
        self.assertEqual(
            list(queries.identity_scopes(self.target)), [{"id": self.a.pk, "name": self.a.name}]
        )
