"""Explicit invitation roles, reviewed grants and shared scoped options."""

import json
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event
from unittest.mock import patch
from uuid import uuid4

from django.conf import settings
from django.db import IntegrityError, close_old_connections, connection, transaction
from django.test import Client, TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from jsonschema import Draft202012Validator, FormatChecker

from access import account_services, clock
from access.access_management_rules import ROLES
from access.authorization import lock_scopes
from access.configuration_queries import configuration, effective_grants
from access.context import OperationContext
from access.contracts import contract
from access.errors import AccessError
from access.invitation_queries import invitation_options
from access.mail import deliver
from access.models import (
    Area,
    AuditEvent,
    Grant,
    Link,
    LoginSession,
    MailDelivery,
    Master,
    Membership,
    Scope,
    User,
)
from access.queries import identity_scopes
from maestras.models import Maestra
from notifications.models import Notification
from notifications.services import publish_invitation_notice


def invitation_assignment_checks():
    from unittest import defaultTestLoader

    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_invitation_assignments.InvitationAssignmentTests",
            "tests.test_access_management.AccessManagementTests.test_options_are_scoped_templates_revisable_and_queries_constant",
            "tests.test_configuration_roles.ConfigurationRoleTests.test_supervisor_names_only_assigned_and_no_creation",
            "tests.test_configuration_roles.ConfigurationRoleTests.test_http_management_without_permission_read_has_no_grant_or_option_leak",
            "tests.test_invitation_areas.InvitationAreaTests.test_single_area_and_both_legacy_forms",
        ]
    )


@override_settings(ALLOWED_HOSTS=["testserver"], ACCESS_MAIL_MODE="capture")
class InvitationAssignmentTests(TransactionTestCase):
    def setUp(self):
        self.scopes = [
            Scope.objects.create(name=f"ámbito-{letter}") for letter in ("a", "b", "ajeno")
        ]
        self.areas = [
            Area.objects.create(scope=scope, code=code, name=code)
            for scope, code in zip(self.scopes, ("COM", "STC", "OTHER"))
        ]
        self.resources = [
            Master.objects.create(scope=scope, name=f"Synthetic resource {index}")
            for index, scope in enumerate(self.scopes)
        ]
        for resource in self.resources[:2]:
            Maestra.objects.create(
                resource=resource, scope_id=resource.scope_id, kind="matriz_unica", synthetic=False
            )
        self.actor = User.objects.create_user(
            "assignment-admin@tfm.test",
            display_name="Admin sintético",
            scope=self.scopes[0],
            status="active",
        )
        for area, resource in zip(self.areas[:2], self.resources[:2]):
            Membership.objects.create(
                user=self.actor, area=area, role="administrator", created_by=self.actor
            )
            for capability in settings.POLICY["capabilities"]:
                Grant.objects.create(
                    user=self.actor,
                    scope=area.scope,
                    capability=capability,
                    resource=resource if capability.startswith("masters.") else None,
                    delegable=True,
                    granted_by=self.actor,
                    reason="Synthetic invitation authority",
                )
        self.context = OperationContext(self.actor.pk, self.actor.session_epoch, uuid4())
        self.client = Client(enforce_csrf_checks=True)
        self.client.force_login(self.actor)
        LoginSession.objects.create(
            key=self.client.session.session_key, user=self.actor, epoch=self.actor.session_epoch
        )
        self.csrf = self.client.get("/api/v1/auth/csrf").json()["csrf_token"]
        limiter = patch("access.api.limit")
        limiter.start()
        self.addCleanup(limiter.stop)

    def permission(self, capability="masters.read", index=0, delegable=False):
        return {
            "capability": capability,
            "resource_id": str(self.resources[index].pk)
            if capability.startswith("masters.")
            else None,
            "delegable": delegable,
        }

    def payload(self, role="operator", email="assignment-new@tfm.test"):
        return {
            "email": email,
            "first_name": "Nombre",
            "last_name": "Sintético",
            "area_assignments": [
                {
                    "area_id": str(area.pk),
                    "role": role,
                    "permissions": [self.permission(index=index)],
                }
                for index, area in enumerate(self.areas[:2])
            ],
        }

    def post(self, data):
        return self.client.post(
            "/api/v1/users",
            json.dumps(data),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf,
        )

    def snapshot(self):
        return [
            list(model.objects.order_by("pk").values())
            for model in (User, Membership, Grant, Link, MailDelivery, Notification)
        ]

    def test_four_roles_and_revised_explicit_grants_only_single_invitation(self):
        actor_before = list(Grant.objects.filter(user=self.actor).order_by("pk").values())
        for index, role in enumerate(ROLES):
            data = self.payload(role, f"assignment-role-{index}@tfm.test")
            data["area_assignments"][0]["permissions"] = []
            data["area_assignments"][1]["role"] = ROLES[-1 - index]
            data["area_assignments"].reverse()
            response = self.post(data)
            self.assertEqual(response.status_code, 201, response.content)
            account = User.objects.get(pk=response.json()["id"])
            self.assertEqual((account.status, account.scope_id), ("pending", self.scopes[0].pk))
            self.assertEqual(
                set(Membership.objects.filter(user=account).values_list("area__code", "role")),
                {("COM", role), ("STC", ROLES[-1 - index])},
            )
            self.assertEqual(
                list(
                    Grant.objects.filter(user=account).values_list(
                        "scope_id", "capability", "delegable"
                    )
                ),
                [(self.scopes[1].pk, "masters.read", False)],
            )
            self.assertEqual(Link.objects.filter(user=account, purpose="invitation").count(), 1)
            self.assertEqual(MailDelivery.objects.filter(user=account).count(), 1)
            self.assertEqual(
                Notification.objects.filter(
                    owner=self.actor,
                    kind="invitation.requested",
                    event_id__in=AuditEvent.objects.filter(account=account).values("id"),
                ).count(),
                1,
            )
            self.assertEqual(
                set(
                    AuditEvent.objects.filter(
                        account=account, action="membership.initialize"
                    ).values_list("scope_id", flat=True)
                ),
                set(scope.pk for scope in self.scopes[:2]),
            )
            self.assertEqual(
                AuditEvent.objects.filter(account=account, action="capability.grant").count(), 1
            )
            self.assertEqual(
                {row["area"]["code"] for row in response.json()["area_memberships"]}, {"COM", "STC"}
            )
        self.assertEqual(
            list(Grant.objects.filter(user=self.actor).order_by("pk").values()), actor_before
        )

    def test_options_contract_scoped_resource_visibility_shared_templates_and_read_only(self):
        before = self.snapshot()
        response = self.client.get("/api/v1/users/invitation-options")
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        document = contract()
        Draft202012Validator(
            {
                "$ref": "#/components/schemas/UserInvitationOptions",
                "components": document["components"],
            },
            format_checker=FormatChecker(),
        ).validate(body)
        self.assertEqual({row["area"]["code"] for row in body["areas"]}, {"COM", "STC"})
        self.assertEqual(
            {resource["id"] for row in body["areas"] for resource in row["resources"]},
            {str(resource.pk) for resource in self.resources[:2]},
        )
        self.assertEqual({row["role"] for row in body["role_templates"]}, set(ROLES))
        self.assertTrue(all(row["version"] == 1 for row in body["role_templates"]))
        self.assertNotIn(str(self.resources[2].pk), json.dumps(body))
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(Client().get("/api/v1/users/invitation-options").status_code, 403)
        self.assertEqual(
            self.client.get("/api/v1/users/invitation-options?extra=1").status_code, 400
        )
        with CaptureQueriesContext(connection) as first:
            invitation_options(self.context)
        for index in range(15):
            Master.objects.create(scope=self.scopes[0], name=f"Synthetic hidden {index}")
        with CaptureQueriesContext(connection) as second:
            again = invitation_options(self.context)
        self.assertEqual(len(first), len(second))
        self.assertEqual(
            {resource["id"] for row in again["areas"] for resource in row["resources"]},
            {str(resource.pk) for resource in self.resources[:2]},
        )

    def test_shapes_limits_unknowns_and_duplicate_permissions_have_zero_partial_writes(self):
        base = self.payload()
        first = base["area_assignments"][0]
        cases = [
            {**base, "area_assignments": []},
            {**base, "scope_id": str(self.scopes[0].pk)},
            {**base, "area_ids": [str(self.areas[0].pk)]},
            {**base, "unknown": True},
            {**base, "display_name": "Mixed identity"},
            {**base, "area_assignments": [first, first]},
            {**base, "area_assignments": [{**first, "role": "Admin"}]},
            {**base, "area_assignments": [{**first, "unknown": True}]},
            {
                **base,
                "area_assignments": [
                    {**first, "permissions": [self.permission(), self.permission(delegable=True)]}
                ],
            },
            {
                **base,
                "area_assignments": [
                    {**first, "permissions": [self.permission()] * 250},
                    {
                        **base["area_assignments"][1],
                        "permissions": [self.permission(index=1)] * 251,
                    },
                ],
            },
            {
                **base,
                "area_assignments": [
                    {"area_id": str(uuid4()), "role": "viewer", "permissions": []}
                    for _ in range(101)
                ],
            },
        ]
        before = self.snapshot()
        for data in cases:
            with self.subTest(data=data):
                self.assertEqual(self.post(data).status_code, 400)
                self.assertEqual(self.snapshot(), before)

    def test_per_area_authority_resource_and_delegation_rechecked_after_options(self):
        invitation_options(self.context)
        cases = [
            lambda: Grant.objects.filter(
                user=self.actor, scope=self.scopes[1], capability="masters.read"
            ).update(delegable=False),
            lambda: Grant.objects.filter(
                user=self.actor, scope=self.scopes[1], capability="accounts.create"
            ).update(revoked_at=clock.now()),
            lambda: Membership.objects.filter(user=self.actor, area=self.areas[1]).update(
                role="supervisor"
            ),
        ]
        for mutate in cases:
            with transaction.atomic():
                mutate()
                before = self.snapshot()
                response = self.post(self.payload())
                self.assertIn(response.status_code, (403, 404))
                self.assertEqual(self.snapshot(), before)
                transaction.set_rollback(True)
        for data in (
            {
                **self.payload(),
                "area_assignments": [
                    {"area_id": str(self.areas[2].pk), "role": "administrator", "permissions": []}
                ],
            },
            {
                **self.payload(),
                "area_assignments": [
                    {
                        "area_id": str(self.areas[0].pk),
                        "role": "viewer",
                        "permissions": [self.permission(index=2)],
                    }
                ],
            },
            {
                **self.payload(),
                "area_assignments": [
                    {"area_id": str(uuid4()), "role": "viewer", "permissions": []}
                ],
            },
        ):
            before = self.snapshot()
            self.assertIn(self.post(data).status_code, (400, 403, 404))
            self.assertEqual(self.snapshot(), before)
        Grant.objects.filter(
            user=self.actor, scope=self.scopes[0], capability="masters.read"
        ).delete()
        hidden_edit = self.payload()
        hidden_edit["area_assignments"] = [
            {
                "area_id": str(self.areas[0].pk),
                "role": "operator",
                "permissions": [self.permission("masters.edit")],
            }
        ]
        before = self.snapshot()
        self.assertIn(self.post(hidden_edit).status_code, (403, 404))
        self.assertEqual(self.snapshot(), before)

    def test_notice_failure_rolls_back_roles_grants_and_all_invitation_writes(self):
        before = self.snapshot()
        audits_before = AuditEvent.objects.count()

        def fail(*args, **kwargs):
            publish_invitation_notice(*args, **kwargs)
            raise RuntimeError("Synthetic failure after notice")

        with (
            patch("access.account_services.publish_invitation_notice", side_effect=fail),
            self.assertRaises(RuntimeError),
        ):
            account_services.create_account(self.context, **self.payload(), delivery=deliver)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(AuditEvent.objects.count(), audits_before)

        def fail_permission(*args, **kwargs):
            raise AssertionError("Permission validation must precede account insert")

        bad = self.payload()
        bad["area_assignments"][1]["permissions"] = [self.permission(index=2)]
        with patch("access.account_services.User.objects.create_user", side_effect=fail_permission):
            with self.assertRaises(AccessError):
                account_services.create_account(self.context, **bad, delivery=deliver)
        self.assertEqual(self.snapshot(), before)

    def test_concurrent_duplicate_email_has_one_account_link_mail_notice_and_grant_set(self):
        barrier = Barrier(2)
        data = self.payload()

        def run():
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                try:
                    account_services.create_account(self.context, **data, delivery=deliver)
                    return "created"
                except IntegrityError:
                    return "duplicate"
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(lambda _: run(), range(2)))
        self.assertEqual(sorted(outcomes), ["created", "duplicate"])
        account = User.objects.get(email=data["email"])
        self.assertEqual(Membership.objects.filter(user=account).count(), 2)
        self.assertEqual(Grant.objects.filter(user=account).count(), 2)
        self.assertEqual(Link.objects.filter(user=account).count(), 1)
        self.assertEqual(MailDelivery.objects.filter(user=account).count(), 1)
        self.assertEqual(Notification.objects.filter(owner=self.actor).count(), 1)

    def test_waiting_creation_revalidates_committed_revocation_and_labels_do_not_rename_history(
        self,
    ):
        invitation_options(self.context)
        starting = Event()

        def run():
            close_old_connections()
            try:
                starting.set()
                try:
                    account_services.create_account(
                        self.context, **self.payload(), delivery=deliver
                    )
                    return "created"
                except AccessError as error:
                    return error.status
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=1) as pool:
            with transaction.atomic():
                lock_scopes([])
                future = pool.submit(run)
                self.assertTrue(starting.wait(timeout=10))
                Grant.objects.filter(
                    user=self.actor, scope=self.scopes[1], capability="masters.read"
                ).update(delegable=False)
            self.assertEqual(future.result(timeout=20), 403)
        self.assertFalse(User.objects.filter(email="assignment-new@tfm.test").exists())
        orphan = Scope.objects.create(name="ámbito-histórico-sin-área")
        Grant.objects.create(
            user=self.actor,
            scope=orphan,
            capability="masters.read",
            delegable=False,
            granted_by=self.actor,
            reason="Synthetic historical orphan",
        )
        labels = {row["id"]: row["name"] for row in identity_scopes(self.actor)}
        self.assertEqual([labels[scope.pk] for scope in self.scopes[:2]], ["COM", "STC"])
        self.assertEqual(labels[orphan.pk], "Área sin configurar")
        groups = configuration(self.actor, effective_grants(self.actor))["permission_groups"]
        self.assertTrue(
            any(
                row["scope_id"] == str(orphan.pk) and row["scope_name"] == "Área sin configurar"
                for row in groups
            )
        )
        self.assertEqual(Scope.objects.get(pk=orphan.pk).name, "ámbito-histórico-sin-área")
        self.assertEqual(
            [Scope.objects.get(pk=scope.pk).name for scope in self.scopes[:2]],
            ["ámbito-a", "ámbito-b"],
        )
