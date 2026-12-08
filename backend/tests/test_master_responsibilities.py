"""Plural responsibility authority, legacy preservation and scoped candidate identity."""

import json
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

from django.db import IntegrityError, close_old_connections, connection, transaction
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from jsonschema import Draft202012Validator, FormatChecker

from access import clock
from access.access_management_services import organization_guard
from access.context import OperationContext
from access.contracts import contract
from access.errors import AccessError
from access.models import Area, AuditEvent, Grant, Master, Membership, Scope, User
from access.queries import responsibility_emails, roles_in_area, user_identities
from maestras import draft_services
from maestras.models import Maestra, ResponsibilityAssignment, ResponsibilityDesignation
from maestras.public import has_current_responsibility
from maestras.publication_services import publish_draft
from maestras.representations import master_detail
from maestras.responsibility_services import update_responsibilities
from notifications.models import Notification
from tests import test_maestras as fixtures


@override_settings(ALLOWED_HOSTS=["testserver"])
class MasterResponsibilityTests(TransactionTestCase):
    def setUp(self):
        fixtures.MasterTests.setUp(self)
        self.other = User.objects.create_user(
            "second-responsible@tfm.test",
            scope=self.scope,
            status="active",
            display_name="Synthetic secondary",
        )
        self.base = f"/api/v1/masters/{self.master.pk}/responsibilities"

    def update(self, add=(), remove=(), *, context=None):
        self.master.refresh_from_db()
        return update_responsibilities(
            context or self.context,
            self.master.pk,
            {
                "expected_revision": self.master.revision,
                "add_user_ids": [str(pk) for pk in add],
                "remove_assignment_ids": [str(pk) for pk in remove],
            },
        )

    def active(self, user):
        return ResponsibilityDesignation.objects.get(
            master=self.master, responsible=user, ended_at__isnull=True
        )

    def test_plural_add_revoke_history_projection_and_no_implicit_grants_or_user_change(self):
        grants = list(Grant.objects.order_by("pk").values())
        before = User.objects.values().get(pk=self.other.pk)
        self.update([self.other.pk])
        self.assertEqual(self.master.responsible_id, self.user.pk)
        self.assertTrue(has_current_responsibility(self.other.pk))
        with self.assertRaises(AccessError):
            organization_guard(self.other, archive=True)
        added = self.active(self.other)
        self.assertEqual(added.assigned_by_id, self.user.pk)
        self.update(remove=[self.active(self.user).pk])
        self.master.refresh_from_db()
        self.assertEqual(self.master.responsible_id, self.other.pk)
        self.assertFalse(has_current_responsibility(self.user.pk))
        self.update(remove=[added.pk])
        added.refresh_from_db()
        self.master.refresh_from_db()
        self.assertIsNone(self.master.responsible_id)
        self.assertIsNotNone(added.ended_at)
        self.assertEqual(added.ended_by_id, self.user.pk)
        self.assertEqual(list(Grant.objects.order_by("pk").values()), grants)
        self.assertEqual(User.objects.values().get(pk=self.other.pk), before)
        self.assertFalse(organization_guard(self.other, archive=True)[1])
        self.assertEqual(
            AuditEvent.objects.filter(
                action="master.responsibilities.update", outcome="success"
            ).count(),
            3,
        )

    def test_invalid_replacement_or_audit_failure_is_atomic(self):
        assignment = self.active(self.user)
        foreign = User.objects.create_user(
            "foreign-responsible@tfm.test",
            scope=Scope.objects.create(name="Foreign synthetic"),
            status="active",
            display_name="Foreign",
        )
        self.master.refresh_from_db()
        revision = self.master.revision
        with self.assertRaises(AccessError):
            self.update([foreign.pk], [assignment.pk])
        assignment.refresh_from_db()
        self.assertIsNone(assignment.ended_at)
        self.master.refresh_from_db()
        self.assertEqual(self.master.revision, revision)
        with patch(
            "maestras.responsibility_services.record_event",
            side_effect=RuntimeError("Synthetic audit failure"),
        ):
            with self.assertRaises(RuntimeError):
                self.update([self.other.pk], [assignment.pk])
        assignment.refresh_from_db()
        self.assertIsNone(assignment.ended_at)
        self.assertFalse(ResponsibilityDesignation.objects.filter(responsible=self.other).exists())
        self.master.refresh_from_db()
        self.assertEqual(self.master.responsible_id, self.user.pk)
        self.assertEqual(self.master.revision, revision)

    def test_active_duplicate_and_stale_removal_cas_rejected_with_database_constraint(self):
        with self.assertRaises(AccessError) as error:
            self.update([self.user.pk])
        self.assertEqual(error.exception.status, 409)
        with self.assertRaises(IntegrityError), transaction.atomic():
            ResponsibilityDesignation.objects.create(master=self.master, responsible=self.user)
        self.update([self.other.pk])
        row = self.active(self.other)
        self.update(remove=[row.pk])
        with self.assertRaises(AccessError) as error:
            self.update(remove=[row.pk])
        self.assertEqual(error.exception.status, 409)
        # Re-designation is a new historical row, never revival of the closed row.
        self.update([self.other.pk])
        self.assertNotEqual(self.active(self.other).pk, row.pk)

    def test_readers_cannot_designate_and_revoke_delegate_is_checked_fresh(self):
        Grant.objects.create(
            user=self.other,
            scope=self.scope,
            resource=self.master.resource,
            capability="masters.read",
            granted_by=self.user,
        )
        context = OperationContext(self.other.pk, self.other.session_epoch, uuid4())
        with self.assertRaises(AccessError) as error:
            self.update([self.other.pk], context=context)
        self.assertEqual(error.exception.status, 404)
        Grant.objects.filter(user=self.user, capability="masters.delegate").update(
            revoked_at=clock.now()
        )
        with self.assertRaises(AccessError):
            self.update([self.other.pk])

    def test_candidates_use_primary_or_active_area_membership_without_accounts_read(self):
        area = Area.objects.create(scope=self.scope, code="RESP", name="Synthetic responsible area")
        other_scope = Scope.objects.create(name="Secondary membership primary")
        current = User.objects.create_user(
            "current-area-member@tfm.test",
            scope=other_scope,
            status="active",
            display_name="Candidate current",
        )
        ended = User.objects.create_user(
            "ended-area-member@tfm.test",
            scope=other_scope,
            status="active",
            display_name="Candidate ended",
        )
        Membership.objects.create(user=current, area=area, role=None, created_by=self.user)
        Membership.objects.create(
            user=ended, area=area, role=None, created_by=self.user, ended_at=clock.now()
        )
        self.assertFalse(Grant.objects.filter(user=self.user, capability="accounts.read").exists())
        response = self.client.get(self.base + "/candidates?q=Candidate&page_size=1")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["count"], 1)
        self.assertEqual(
            response.json()["results"],
            [{"id": str(current.pk), "display_name": current.display_name, "role": None}],
        )
        self.update([current.pk])
        with self.assertRaises(AccessError):
            self.update([ended.pk])
        for q in ("page_size=101", "page=0", "q=" + "x" * 151, "page=1&page=2"):
            self.assertEqual(self.client.get(self.base + "/candidates?" + q).status_code, 400)

    def test_candidate_roles_are_area_specific_nullable_and_constant_per_page(self):
        area = Area.objects.create(scope=self.scope, code="CAND", name="Candidate area")
        foreign = Scope.objects.create(name="Candidate secondary primary")
        other_area = Area.objects.create(scope=foreign, code="ELSE", name="Other role area")
        people = []
        for suffix, name, scope in (
            ("local", "Alpha", self.scope),
            ("secondary", "Beta", foreign),
            ("none", "Delta", self.scope),
            ("ended", "Gamma", self.scope),
            ("excluded", "Excluded", foreign),
        ):
            people.append(
                User.objects.create_user(
                    f"candidate-role-{suffix}@tfm.test",
                    scope=scope,
                    status="active",
                    display_name="Candidate " + name,
                )
            )
        local, secondary, unassigned, ended, excluded = people
        Membership.objects.create(user=local, area=area, role="operator", created_by=self.user)
        Membership.objects.create(
            user=secondary, area=area, role="supervisor", created_by=self.user
        )
        Membership.objects.create(
            user=secondary, area=other_area, role="administrator", created_by=self.user
        )
        for user in (ended, excluded):
            Membership.objects.create(
                user=user,
                area=area,
                role="administrator",
                created_by=self.user,
                ended_at=clock.now(),
            )
        Grant.objects.create(
            user=unassigned,
            scope=self.scope,
            resource=self.master.resource,
            capability="masters.delegate",
            granted_by=self.user,
        )
        url = self.base + "/candidates"
        with CaptureQueriesContext(connection) as small:
            response = self.client.get(url, {"q": "Candidate", "page_size": 100})
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["count"], 4)
        rows = {row["id"]: row for row in response.json()["results"]}
        self.assertEqual(rows[str(local.pk)]["role"], "operator")
        self.assertEqual(rows[str(secondary.pk)]["role"], "supervisor")
        self.assertIsNone(rows[str(unassigned.pk)]["role"])
        self.assertIsNone(rows[str(ended.pk)]["role"])
        self.assertNotIn(str(excluded.pk), rows)
        self.assertTrue(all(set(row) == {"id", "display_name", "role"} for row in rows.values()))
        with patch("maestras.responsibility_api.roles_in_area", wraps=roles_in_area) as role_map:
            first = self.client.get(url, {"q": "Candidate", "page_size": 2}).json()
            role_map.assert_called_once_with(self.master.scope_id, [local.pk, secondary.pk])
        second = self.client.get(first["next"]).json()
        self.assertEqual(first["count"], second["count"])
        self.assertEqual(
            [row["display_name"] for row in first["results"]], ["Candidate Alpha", "Candidate Beta"]
        )
        self.assertIsNone(second["next"])
        for index in range(5):
            User.objects.create_user(
                f"more-candidate-{index}@tfm.test",
                scope=self.scope,
                status="active",
                display_name=f"Candidate Extra {index}",
            )
        with CaptureQueriesContext(connection) as many:
            response = self.client.get(url, {"q": "Candidate", "page_size": 100})
        self.assertEqual(response.json()["count"], 9)
        self.assertEqual(len(small), len(many))

    def test_legacy_single_facade_rejects_plural_and_never_removes_others(self):
        self.update([self.other.pk])
        self.master.refresh_from_db()
        with self.assertRaises(AccessError) as error:
            draft_services.assign_responsible(
                self.context,
                self.master.pk,
                expected_revision=self.master.revision,
                responsible_id=None,
            )
        self.assertEqual(error.exception.status, 409)
        self.assertEqual(
            self.master.responsibility_designations.filter(ended_at__isnull=True).count(), 2
        )
        self.update(remove=[self.active(self.user).pk])
        self.master.refresh_from_db()
        draft_services.assign_responsible(
            self.context,
            self.master.pk,
            expected_revision=self.master.revision,
            responsible_id=None,
        )
        self.master.refresh_from_db()
        self.assertIsNone(self.master.responsible_id)

    def test_secondary_designated_publisher_needs_publish_and_notice_still_targets_only_actor(self):
        self.update([self.other.pk])
        self.draft, _ = draft_services.change_row(
            self.context,
            self.master.pk,
            self.draft.pk,
            {"expected_revision": 0, "values": {self.fields[0]["id"]: "Synthetic published row"}},
        )
        self.draft, _ = draft_services.validate_draft(
            self.context, self.master.pk, self.draft.pk, {"expected_revision": self.draft.revision}
        )
        context = OperationContext(self.other.pk, self.other.session_epoch, uuid4())
        data = {
            "expected_revision": self.draft.revision,
            "period": self.draft.period,
            "request_id": str(uuid4()),
            "reason": "Synthetic secondary publish",
        }
        with self.assertRaises(AccessError):
            publish_draft(context, self.master.pk, self.draft.pk, data)
        for cap in ("read", "publish"):
            Grant.objects.create(
                user=self.other,
                scope=self.scope,
                resource=self.master.resource,
                capability="masters." + cap,
                granted_by=self.user,
            )
        self.assertIn(
            "masters.publish",
            master_detail(
                self.master,
                {"capabilities": ["masters.read", "masters.publish"]},
                actor_id=self.other.pk,
            )["available_operations"],
        )
        version = publish_draft(context, self.master.pk, self.draft.pk, data)
        self.assertEqual(version.published_by_id, self.other.pk)
        self.assertEqual(
            set(
                Notification.objects.filter(kind="master.published").values_list(
                    "owner_id", flat=True
                )
            ),
            {self.other.pk},
        )
        self.update(remove=[self.active(self.other).pk])
        self.assertNotIn(
            "masters.publish",
            master_detail(
                self.master,
                {"capabilities": ["masters.read", "masters.publish"]},
                actor_id=self.other.pk,
            )["available_operations"],
        )
        self.master.refresh_from_db()
        draft = draft_services.create_draft(
            self.context,
            self.master.pk,
            {
                "expected_revision": self.master.revision,
                "period": "2026-11",
                "base_version_id": str(version.pk),
            },
        )
        with self.assertRaises(AccessError):
            publish_draft(
                context,
                self.master.pk,
                draft.pk,
                {
                    "expected_revision": 0,
                    "period": "2026-11",
                    "request_id": str(uuid4()),
                    "reason": "Denied after designation revoked",
                },
            )
        self.assertTrue(
            Grant.objects.filter(
                user=self.other, capability="masters.publish", revoked_at__isnull=True
            ).exists()
        )

    def test_http_plural_shapes_candidates_actions_and_resource_isolation(self):
        response = self.client.get(self.base)
        self.assertEqual(response.status_code, 200, response.content)
        document = contract()

        def validate(response, path, method):
            schema = document["paths"][path][method]["responses"]["200"]["content"][
                "application/json"
            ]["schema"]
            Draft202012Validator(
                {**schema, "components": document["components"]}, format_checker=FormatChecker()
            ).validate(response.json())

        validate(response, "/masters/{master_id}/responsibilities", "get")
        response = self.client.get(self.base + "/candidates")
        validate(response, "/masters/{master_id}/responsibilities/candidates", "get")
        self.master.refresh_from_db()
        response = self.client.post(
            self.base,
            json.dumps(
                {
                    "expected_revision": self.master.revision,
                    "add_user_ids": [str(self.other.pk)],
                    "remove_assignment_ids": [],
                }
            ),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 200, response.content)
        validate(response, "/masters/{master_id}/responsibilities", "post")
        self.assertEqual(
            {
                row["responsible"]["id"]: row["responsible_email"]
                for row in response.json()["assignments"]
            },
            {str(self.user.pk): self.user.email, str(self.other.pk): self.other.email},
        )
        for row in response.json()["assignments"]:
            self.assertEqual(set(row["responsible"]), {"id", "display_name"})
            self.assertEqual(set(row["assigned_by"]), {"id", "display_name"})
        detail = self.client.get(f"/api/v1/masters/{self.master.pk}").json()
        self.assertEqual(
            {row["id"] for row in detail["responsibles"]}, {str(self.user.pk), str(self.other.pk)}
        )
        catalog = self.client.get("/api/v1/masters")
        self.assertEqual(catalog.status_code, 200, catalog.content)
        entry = next(row for row in catalog.json()["results"] if row["id"] == str(self.master.pk))
        self.assertEqual(entry["responsibles"], detail["responsibles"])
        self.assertTrue(all(set(row) == {"id", "display_name"} for row in entry["responsibles"]))
        Grant.objects.filter(user=self.user, capability="masters.delegate").update(
            revoked_at=clock.now()
        )
        self.assertEqual(self.client.get(self.base).json()["available_actions"], [])
        self.assertEqual(self.client.get(self.base + "/candidates").status_code, 404)
        self.assertEqual(
            self.client.get(f"/api/v1/masters/{uuid4()}/responsibilities").status_code, 404
        )
        Grant.objects.filter(user=self.user, capability="masters.read").update(
            revoked_at=clock.now()
        )
        self.assertEqual(self.client.get(self.base).status_code, 404)

    def test_contact_lookup_only_current_designations_after_resource_authorization(self):
        self.update([self.other.pk])
        self.update(remove=[self.active(self.user).pk])
        with patch(
            "maestras.responsibility_api.responsibility_emails", wraps=responsibility_emails
        ) as lookup:
            response = self.client.get(self.base)
            self.assertEqual(response.status_code, 200, response.content)
            lookup.assert_called_once_with(self.scope.pk, [self.other.pk])
        row = response.json()["assignments"][0]
        self.assertEqual(row["responsible_email"], self.other.email)
        self.assertNotIn(self.user.email, response.content.decode())
        self.assertEqual(
            set(user_identities([self.other.pk])[self.other.pk]), {"id", "display_name"}
        )
        Grant.objects.filter(user=self.user, capability="masters.read").update(
            revoked_at=clock.now()
        )
        with patch("maestras.responsibility_api.responsibility_emails") as lookup:
            self.assertEqual(self.client.get(self.base).status_code, 404)
            self.assertEqual(
                self.client.get(f"/api/v1/masters/{uuid4()}/responsibilities").status_code, 404
            )
            lookup.assert_not_called()

    def test_contact_is_null_for_inactive_archived_or_no_longer_scoped_responsible(self):
        self.update([self.other.pk])
        foreign = Scope.objects.create(name="Contact foreign synthetic")
        for changes in (
            {"status": "inactive"},
            {"status": "active", "archived_at": clock.now()},
            {"status": "active", "archived_at": None, "scope": foreign},
        ):
            with self.subTest(changes=tuple(changes)):
                User.objects.filter(pk=self.other.pk).update(**changes)
                response = self.client.get(self.base)
                self.assertEqual(response.status_code, 200, response.content)
                row = next(
                    row
                    for row in response.json()["assignments"]
                    if row["responsible"]["id"] == str(self.other.pk)
                )
                self.assertIsNone(row["responsible_email"])
                self.assertNotIn(self.other.email, response.content.decode())
        area = Area.objects.create(scope=self.scope, code="CONTACT", name="Contact area")
        membership = Membership.objects.create(user=self.other, area=area, created_by=self.user)
        self.assertEqual(
            responsibility_emails(self.scope.pk, [self.other.pk]), {self.other.pk: self.other.email}
        )
        membership.ended_at = clock.now()
        membership.save(update_fields=["ended_at"])
        self.assertEqual(responsibility_emails(self.scope.pk, [self.other.pk]), {})

    def test_concurrent_cas_has_one_winner_and_one_success_audit(self):
        self.master.refresh_from_db()
        data = {
            "expected_revision": self.master.revision,
            "add_user_ids": [str(self.other.pk)],
            "remove_assignment_ids": [],
        }
        barrier = Barrier(2, timeout=10)

        def run():
            close_old_connections()
            try:
                barrier.wait()
                update_responsibilities(self.context, self.master.pk, data)
                return "success"
            except AccessError as error:
                return error.code
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = [future.result(timeout=20) for future in [pool.submit(run), pool.submit(run)]]
        self.assertEqual(sorted(results), ["conflict", "success"])
        self.assertEqual(
            AuditEvent.objects.filter(
                action="master.responsibilities.update", outcome="success"
            ).count(),
            1,
        )


class PluralResponsibilityMigrationTests(TransactionTestCase):
    def test_current_legacy_and_history_preserved_without_invented_dates_or_actor(self):
        executor = MigrationExecutor(connection)
        latest = executor.loader.graph.leaf_nodes()
        old = [("maestras", "0005_atomic_row_batch_receipts")]
        executor.migrate(old)
        try:
            apps = executor.loader.project_state(old).apps
            scope = Scope.objects.create(name="Synthetic legacy responsibility")
            user = User.objects.create_user(
                "legacy-designated@tfm.test", scope=scope, display_name="Synthetic legacy"
            )
            masters = []
            for index in range(2):
                resource = Master.objects.create(scope=scope, name=f"Synthetic legacy {index}")
                masters.append(
                    apps.get_model("maestras", "Maestra").objects.create(
                        resource_id=resource.pk,
                        scope_id=scope.pk,
                        kind="backs_agrupados",
                        synthetic=bool(index),
                        responsible_id=user.pk,
                    )
                )
            history = apps.get_model("maestras", "ResponsibilityAssignment").objects.create(
                master=masters[0], responsible_id=user.pk, assigned_by_id=user.pk
            )
            before = list(apps.get_model("maestras", "Maestra").objects.order_by("pk").values())
            MigrationExecutor(connection).migrate(latest)
            known = ResponsibilityDesignation.objects.get(master_id=masters[0].pk)
            unknown = ResponsibilityDesignation.objects.get(master_id=masters[1].pk)
            self.assertEqual(
                (known.assigned_at, known.assigned_by_id), (history.assigned_at, user.pk)
            )
            self.assertEqual((unknown.assigned_at, unknown.assigned_by_id), (None, None))
            self.assertEqual(list(Maestra.objects.order_by("pk").values()), before)
            self.assertEqual(ResponsibilityAssignment.objects.count(), 1)
            self.assertFalse(AuditEvent.objects.exists())
            self.assertFalse(Grant.objects.exists())
        finally:
            MigrationExecutor(connection).migrate(latest)
