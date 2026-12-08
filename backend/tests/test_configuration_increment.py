"""Focused configuration evolution invariants; synthetic data only."""

import json
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier
from types import SimpleNamespace
from unittest import defaultTestLoader
from unittest.mock import patch
from uuid import UUID, uuid4

from django.contrib.sessions.models import Session
from django.db import close_old_connections, connection, transaction
from django.db.migrations.executor import MigrationExecutor
from django.http import HttpResponse
from django.test import (
    Client,
    RequestFactory,
    SimpleTestCase,
    TransactionTestCase,
    override_settings,
)
from jsonschema import Draft202012Validator, FormatChecker

from access import clock
from access import configuration_detail_queries as details
from access import session_batch_services as batches
from access.audit import audited_operation, event
from access.context import AuditContext, OperationContext
from access.contracts import contract
from access.errors import AccessError
from access.http_helpers import operation_context
from access.middleware import CorrelationMiddleware
from access.models import (
    AuditEvent,
    Grant,
    Link,
    LoginSession,
    Scope,
    SupervisorAssignment,
    User,
)
from access.representations import UserSerializer
from tests import test_configuration_roles as role_fixtures


def existing_access_regressions():
    """Selection for the existing Django runner; excludes the new block and Maestras suites."""
    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_identity",
            "tests.test_profile_optional",
            "tests.test_remember_sessions",
            "tests.test_operation_context",
            "tests.test_configuration",
            "tests.test_notifications",
            "tests.test_schema",
            "tests.test_routes",
        ]
    )


class OperationIdentityValidationTests(SimpleTestCase):
    def test_context_identity_is_stable_nested_and_independent_of_correlation(self):
        actor = SimpleNamespace(pk=uuid4(), scope_id=uuid4())
        correlation = uuid4()
        first = OperationContext(actor.pk, 0, correlation)
        second = OperationContext(actor.pk, 0, correlation)
        self.assertNotEqual(first.operation_id, second.operation_id)
        self.assertEqual(first.audit(actor).operation_id, first.operation_id)
        self.assertIsNone(AuditContext(correlation).operation_id)
        for invalid in (None, "client-operation", 1):
            with self.assertRaises(AccessError):
                OperationContext(actor.pk, 0, correlation, invalid)

    def test_details_cannot_forge_identity_or_modify_the_callers_dictionary(self):
        operation_id = uuid4()
        details = {"operation_id": str(uuid4()), "recorded_field": "synthetic"}
        original = dict(details)
        with patch("access.audit.AuditEvent.objects.create") as create:
            event(AuditContext(uuid4(), operation_id=operation_id), "synthetic", details=details)
            self.assertEqual(create.call_args.kwargs["details"]["operation_id"], str(operation_id))
            event(AuditContext(uuid4()), "synthetic", details=details)
            self.assertNotIn("operation_id", create.call_args.kwargs["details"])
        self.assertEqual(details, original)

    def test_request_ignores_identity_headers_and_reuses_its_server_context(self):
        forged = uuid4()
        request = RequestFactory().get("/api/v1/profile", HTTP_X_OPERATION_ID=str(forged))
        request.user = SimpleNamespace(pk=uuid4())
        request.access_session = SimpleNamespace(epoch=0)
        with patch.object(request, "get_host", return_value="testserver"):
            CorrelationMiddleware(lambda value: HttpResponse())(request)
        self.assertIsInstance(request.operation_id, UUID)
        self.assertNotEqual(request.operation_id, forged)
        self.assertNotEqual(request.operation_id, request.correlation_id)
        self.assertEqual(
            operation_context(request).operation_id, operation_context(request).operation_id
        )


class OperationIdentityPersistenceTests(TransactionTestCase):
    def setUp(self):
        self.scope = Scope.objects.create(name="configuration-context-synthetic")
        self.user = User.objects.create_user(
            "configuration-context@tfm.test", scope=self.scope, status="active"
        )
        self.context = OperationContext(self.user.pk, self.user.session_epoch, uuid4())

    def test_nested_service_events_share_identity_and_denial_survives_rollback_once(self):
        event(self.context.audit(self.user), "synthetic.first", self.user)
        event(self.context.audit(self.user), "synthetic.nested", self.user)
        self.assertEqual(
            set(AuditEvent.objects.values_list("details__operation_id", flat=True)),
            {str(self.context.operation_id)},
        )
        AuditEvent.objects.all().delete()

        @audited_operation("synthetic.inner")
        def inner(context):
            with transaction.atomic():
                event(context.audit(self.user), "synthetic.rolled_back", self.user)
                raise AccessError("conflict", 409)

        @audited_operation("synthetic.outer")
        def outer(context):
            inner(context)

        with self.assertRaises(AccessError):
            outer(self.context)
        recorded = AuditEvent.objects.get()
        self.assertEqual(recorded.action, "synthetic.inner")
        self.assertEqual(recorded.details["operation_id"], str(self.context.operation_id))

    def test_new_public_identity_is_unique_and_contact_is_absent_from_shared_identity(self):
        first = LoginSession.objects.create(key="synthetic-registry-one", user=self.user, epoch=0)
        second = LoginSession.objects.create(key="synthetic-registry-two", user=self.user, epoch=0)
        self.assertNotEqual(first.public_id, second.public_id)
        self.assertEqual((first.alias, second.alias), (None, None))
        self.user.phone = "+51 123 456 789"
        self.user.extension = "0016"
        self.user.job_title = "Cargo sintético"
        self.user.save(update_fields=["phone", "extension", "job_title"])
        with patch.object(UserSerializer, "photo_timestamp", return_value=None):
            result = UserSerializer(self.user).data
        for field in ("phone", "extension", "job_title"):
            self.assertNotIn(field, result)


class ConfigurationMigrationPreservationTests(TransactionTestCase):
    def test_legacy_sessions_keep_credentials_epochs_deadlines_and_revocations(self):
        executor = MigrationExecutor(connection)
        latest = executor.loader.graph.leaf_nodes()
        old_target = [("access", "0009_supervisor_assignment_audit_details")]
        try:
            executor.migrate(old_target)
            old = executor.loader.project_state(old_target).apps
            scope = old.get_model("access", "Scope").objects.create(name="migration-synthetic")
            user = old.get_model("access", "User").objects.create(
                email="migration-configuration@tfm.test",
                display_name="Legado sintético",
                scope_id=scope.pk,
                status="active",
                session_epoch=7,
            )
            sessions = old.get_model("access", "LoginSession")
            started = clock.now() - timedelta(days=2)
            for index in range(3):
                sessions.objects.create(
                    key=f"synthetic-legacy-session-{index}",
                    user_id=user.pk,
                    epoch=7,
                    started_at=started,
                    activity_at=started + timedelta(hours=index),
                    remember_me=index == 1,
                    remember_expires_at=started + timedelta(days=7) if index == 1 else None,
                    revoked_at=started + timedelta(hours=5) if index == 2 else None,
                )
            before = list(sessions.objects.order_by("key").values())
            user_before = old.get_model("access", "User").objects.values().get(pk=user.pk)
            executor = MigrationExecutor(connection)
            executor.migrate(latest)
            after = list(LoginSession.objects.order_by("key").values())
            self.assertEqual(len(after), 3)
            self.assertEqual(len({item["public_id"] for item in after}), 3)
            for original, migrated in zip(before, after, strict=True):
                self.assertIsInstance(migrated["public_id"], UUID)
                self.assertIsNone(migrated["alias"])
                self.assertEqual({key: migrated[key] for key in original}, original)
            current = User.objects.values().get(pk=user.pk)
            self.assertEqual({key: current[key] for key in user_before}, user_before)
            self.assertEqual(
                [current[key] for key in ("phone", "extension", "job_title")], [None] * 3
            )
        finally:
            MigrationExecutor(connection).migrate(latest)


@override_settings(ALLOWED_HOSTS=["testserver"])
class ConfigurationToolsTests(TransactionTestCase):
    user = role_fixtures.ConfigurationRoleTests.user
    grant_all = role_fixtures.ConfigurationRoleTests.grant_all
    context = role_fixtures.ConfigurationRoleTests.context

    def setUp(self):
        role_fixtures.ConfigurationRoleTests.setUp(self)
        self.client = self.client_for(self.admin)

    def client_for(self, user):
        user.refresh_from_db()
        client = Client(enforce_csrf_checks=True)
        client.force_login(user)
        LoginSession.objects.create(
            key=client.session.session_key, user=user, epoch=user.session_epoch
        )
        client.get("/api/v1/auth/csrf")
        return client

    def send(self, path, data, *, method="post", client=None):
        client = client or self.client
        return getattr(client, method)(
            path,
            json.dumps(data),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
        )

    def validate(self, response, schema):
        self.assertEqual(response.status_code, 200, response.content[:300])
        Draft202012Validator(
            {"$ref": "#/components/schemas/" + schema, "components": contract()["components"]},
            format_checker=FormatChecker(),
        ).validate(response.json())
        return response.json()

    def session(self, user, *, expired=False, store=True, epoch=None):
        started = clock.now() - timedelta(days=60) if expired else clock.now()
        row = LoginSession.objects.create(
            key=uuid4().hex,
            user=user,
            epoch=user.session_epoch if epoch is None else epoch,
            started_at=started,
            activity_at=started,
        )
        if store:
            Session.objects.create(
                session_key=row.key,
                session_data="synthetic",
                expire_date=clock.now() + timedelta(days=1),
            )
        return row

    def test_partial_private_profile_and_operation_ids_never_log_contact(self):
        phone = "+51 (123) 456-789"
        result = self.validate(
            self.send(
                "/api/v1/profile",
                {"phone": "  " + phone + "  ", "extension": "0016", "job_title": "Cargo sintético"},
                method="patch",
            ),
            "Profile",
        )
        self.assertEqual(result["phone"], phone)
        for invalid in (
            {},
            {"first_name": "Nombre"},
            {"phone": "invalid"},
            {"job_title": "bad\ntext"},
            {"city": "\nLima"},
            {"office": "unknown"},
        ):
            self.assertEqual(self.send("/api/v1/profile", invalid, method="patch").status_code, 400)
        self.assertEqual(
            self.send("/api/v1/profile", {"phone": None}, method="patch").status_code, 200
        )
        me = self.client.get("/api/v1/auth/me").json()
        self.assertNotIn("phone", me["user"])
        self.assertNotIn(phone, json.dumps(list(AuditEvent.objects.values("details", "reason"))))
        profile_event = AuditEvent.objects.filter(action="profile.update").first()
        self.assertIsInstance(UUID(profile_event.details["operation_id"]), UUID)
        self.assertNotEqual(
            profile_event.details["operation_id"], str(profile_event.correlation_id)
        )

    def test_own_sessions_alias_cas_selective_atomicity_and_current_flush(self):
        own = self.session(self.admin)
        second_own = self.session(self.admin)
        foreign = self.session(self.member)
        before = LoginSession.objects.values().get(pk=own.pk)
        response = self.send(
            f"/api/v1/auth/sessions/{own.public_id}",
            {"alias": "Mi sesión", "expected_alias": None},
            method="patch",
        )
        self.validate(response, "OwnSession")
        after = LoginSession.objects.values().get(pk=own.pk)
        self.assertEqual(
            {k: v for k, v in before.items() if k != "alias"},
            {k: v for k, v in after.items() if k != "alias"},
        )
        self.assertEqual(
            self.send(
                f"/api/v1/auth/sessions/{own.public_id}",
                {"alias": None, "expected_alias": None},
                method="patch",
            ).status_code,
            409,
        )
        data = {
            "session_ids": [str(own.public_id), str(foreign.public_id)],
            "confirm": True,
            "include_current": False,
        }
        self.assertEqual(self.send("/api/v1/auth/sessions/revoke-selected", data).status_code, 404)
        self.assertIsNone(LoginSession.objects.get(pk=own.pk).revoked_at)
        data["session_ids"] = [str(own.public_id), str(second_own.public_id)]
        self.assertEqual(
            self.validate(
                self.send("/api/v1/auth/sessions/revoke-selected", data), "OwnSessionsRevokeResult"
            )["revoked"],
            2,
        )
        self.assertEqual(
            self.send("/api/v1/auth/sessions/revoke-selected", data).json()["already_closed"], 2
        )
        listed = self.validate(self.client.get("/api/v1/auth/sessions"), "OwnSessionsPage")
        self.assertNotIn(own.key, json.dumps(listed))
        self.assertNotIn(str(foreign.public_id), json.dumps(listed))
        current = LoginSession.objects.get(pk=self.client.session.session_key)
        data["session_ids"] = [str(current.public_id)]
        self.assertEqual(self.send("/api/v1/auth/sessions/revoke-selected", data).status_code, 409)
        data["include_current"] = True
        self.assertTrue(
            self.send("/api/v1/auth/sessions/revoke-selected", data).json()["current_revoked"]
        )
        self.assertEqual(self.client.get("/api/v1/auth/sessions").status_code, 403)

    def test_own_security_filter_provenance_and_queries_rejected(self):
        mine = event(self.ctx.audit(self.admin), "login", self.admin)
        event(self.ctx.audit(self.admin), "login", self.member)
        event(self.ctx.audit(self.admin), "capability.grant", self.admin)
        data = self.validate(
            self.client.get("/api/v1/auth/security-events"), "OwnSecurityEventsPage"
        )
        self.assertEqual([item["id"] for item in data["results"]], [str(mine.pk)])
        for url in (
            "/api/v1/auth/security-events?user_id=" + str(self.member.pk),
            "/api/v1/auth/sessions?page=1&page=2",
            "/api/v1/auth/sessions?page_size=51",
            "/api/v1/profile/work-context?x=1",
        ):
            self.assertEqual(self.client.get(url).status_code, 400)
        Grant.objects.filter(user=self.member).delete()
        Grant.objects.create(
            user=self.member,
            scope=self.scope,
            resource=self.master,
            capability="masters.read",
            granted_by=self.admin,
        )
        member_client = self.client_for(self.member)
        own_grants = member_client.get("/api/v1/auth/me").json()["capabilities"]
        self.assertEqual(len(own_grants), 1)
        self.assertIsNone(own_grants[0]["granted_by"])
        self.assertIsNone(own_grants[0]["granted_by_display_name"])
        administrative = self.client.get("/api/v1/auth/me").json()["capabilities"]
        self.assertTrue(
            all(row["granted_by_display_name"] == self.admin.display_name for row in administrative)
        )
        self.assertTrue(
            all(not ({"email", "phone", "extension"} & row.keys()) for row in administrative)
        )
        own_work = self.validate(
            member_client.get("/api/v1/profile/work-context"), "ProfileWorkContext"
        )
        self.assertEqual(own_work["supervisors"][0]["supervisor"]["id"], str(self.supervisor.pk))
        self.assertEqual(
            self.send(
                f"/api/v1/users/{self.member.pk}/sessions/revoke-all",
                {"reason": "Cierre sintético"},
            ).status_code,
            204,
        )
        member_client = self.client_for(self.member)
        history = member_client.get("/api/v1/auth/security-events").json()["results"]
        self.assertTrue(any(row["action"] == "accounts.sessions.revoke" for row in history))

    def test_invitation_evidence_and_reuse_of_administrative_projection(self):
        self.member.status = "pending"
        self.member.save(update_fields=["status"])
        link = Link.objects.create(
            user=self.member,
            purpose="invitation",
            digest="1" * 64,
            expires_at=clock.now() - timedelta(seconds=1),
        )
        self.assertEqual(details.invitation_status(self.admin, self.member)["state"], "expired")
        link.consumed_at = clock.now()
        link.save(update_fields=["consumed_at"])
        self.assertEqual(details.invitation_status(self.admin, self.member)["state"], "unavailable")
        self.member.status = "active"
        self.member.save(update_fields=["status"])
        self.assertEqual(details.invitation_status(self.admin, self.member)["state"], "unavailable")
        event(self.ctx.audit(self.admin), "invitation.confirm", self.member)
        self.assertEqual(details.invitation_status(self.admin, self.member)["state"], "activated")
        data = self.validate(
            self.client.get(f"/api/v1/users/{self.member.pk}/access-management"), "AccessManagement"
        )
        self.assertEqual(data["invitation"]["state"], "activated")

    def test_comparison_effective_sets_scope_and_supervisor_isolation(self):
        Grant.objects.create(
            user=self.member,
            scope=self.scope,
            resource=self.master,
            capability="masters.read",
            granted_by=self.admin,
        )
        url = f"/api/v1/users/access-comparison?before_id={self.member.pk}&after_id={self.outsider.pk}&scope_id={self.scope.pk}"
        result = self.validate(self.client.get(url), "UserAccessComparison")
        self.assertEqual(result["counts"], {"common": 0, "added": 0, "removed": 1})
        supervisor = self.client_for(self.supervisor)
        self.assertEqual(supervisor.get(url).status_code, 404)
        SupervisorAssignment.objects.create(
            area=self.area, supervisor=self.supervisor, member=self.outsider, assigned_by=self.admin
        )
        self.assertEqual(supervisor.get(url).status_code, 200)

        def changed(*args, **kwargs):
            from access.configuration_queries import effective_grants

            Grant.objects.filter(user=self.member).update(revoked_at=clock.now())
            return effective_grants(*args, **kwargs)

        with patch("access.configuration_detail_queries.effective_grants", side_effect=changed):
            self.assertEqual(self.client.get(url).status_code, 409)

    def test_batch_rejects_partial_foreign_targets_stale_new_session_and_replay(self):
        live = self.session(self.member)
        self.session(self.member, expired=True)
        self.session(self.member, store=False)
        self.session(self.member, epoch=99)
        data = {"action": "revoke_sessions", "user_ids": [str(self.member.pk)]}
        preview = self.validate(
            self.send("/api/v1/users/batch/preview", data), "UserSessionsBatchPreview"
        )
        self.assertEqual(preview["sessions_to_revoke"], 1)
        self.assertFalse(AuditEvent.objects.filter(action="previewUserSessionsBatch").exists())
        LoginSession.objects.filter(pk=live.pk).update(activity_at=clock.now())
        confirmed = {**data, "confirm": True, "token": preview["token"]}
        self.session(self.member)
        self.assertEqual(self.send("/api/v1/users/batch/confirm", confirmed).status_code, 409)
        self.assertIsNone(LoginSession.objects.get(pk=live.pk).revoked_at)
        preview = self.send("/api/v1/users/batch/preview", data).json()
        confirmed["token"] = preview["token"]
        self.assertEqual(
            self.validate(
                self.send("/api/v1/users/batch/confirm", confirmed), "UserSessionsBatchResult"
            )["revoked_sessions"],
            2,
        )
        self.assertEqual(self.send("/api/v1/users/batch/confirm", confirmed).status_code, 409)
        self.assertEqual(self.client.get("/api/v1/auth/me").status_code, 200)
        supervisor = self.client_for(self.supervisor)
        invalid = {
            "action": "revoke_sessions",
            "user_ids": [str(self.member.pk), str(self.outsider.pk)],
        }
        self.assertEqual(
            self.send("/api/v1/users/batch/preview", invalid, client=supervisor).status_code, 404
        )
        self.assertEqual(
            self.send(
                "/api/v1/users/batch/preview",
                {"action": "revoke_sessions", "user_ids": [str(self.admin.pk)]},
            ).status_code,
            400,
        )

    def test_batch_concurrent_confirm_has_single_winner_even_without_sessions(self):
        data = {
            "action": "revoke_sessions",
            "user_ids": [str(self.member.pk), str(self.outsider.pk)],
        }
        preview = batches.preview(self.ctx, data)
        barrier = Barrier(2)

        def execute():
            close_old_connections()
            try:
                context = OperationContext(self.admin.pk, self.admin.session_epoch, uuid4())
                barrier.wait(timeout=10)
                try:
                    batches.confirm(context, {**data, "confirm": True, "token": preview["token"]})
                    return 200
                except AccessError as error:
                    return error.status
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(execute) for _ in range(2)]
            self.assertEqual(sorted(future.result(timeout=30) for future in futures), [200, 409])
        events = list(AuditEvent.objects.filter(action="accounts.sessions.revoke"))
        self.assertEqual(len(events), 2)
        self.assertEqual(len({item.details["operation_id"] for item in events}), 1)

    def test_batch_expiry_authority_revocation_and_mid_apply_failure_are_atomic(self):
        data = {
            "action": "revoke_sessions",
            "user_ids": [str(self.member.pk), str(self.outsider.pk)],
        }
        first = self.session(self.member)
        second = self.session(self.outsider)
        preview = batches.preview(self.ctx, data)
        confirmed = {**data, "confirm": True, "token": preview["token"]}
        import time

        with patch("django.core.signing.time.time", return_value=time.time() + 301):
            with self.assertRaises(AccessError) as error:
                batches.confirm(self.ctx, confirmed)
        self.assertEqual(error.exception.status, 409)
        original = batches.revoke_sessions
        calls = 0

        def failing(target):
            nonlocal calls
            calls += 1
            original(target)
            if calls == 2:
                raise RuntimeError("synthetic rollback")

        with patch.object(batches, "revoke_sessions", side_effect=failing):
            with self.assertRaises(RuntimeError):
                batches.confirm(self.ctx, confirmed)
        self.assertIsNone(LoginSession.objects.get(pk=first.pk).revoked_at)
        self.assertIsNone(LoginSession.objects.get(pk=second.pk).revoked_at)
        self.assertTrue(Session.objects.filter(pk=first.key).exists())
        self.assertFalse(AuditEvent.objects.filter(action="accounts.sessions.revoke").exists())
        Grant.objects.filter(user=self.admin, capability="accounts.sessions.revoke").update(
            revoked_at=clock.now()
        )
        with self.assertRaises(AccessError) as error:
            batches.confirm(self.ctx, confirmed)
        self.assertEqual(error.exception.status, 404)
        self.assertIsNone(LoginSession.objects.get(pk=first.pk).revoked_at)
