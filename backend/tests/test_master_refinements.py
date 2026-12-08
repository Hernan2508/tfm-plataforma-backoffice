"""Registered impact, immutable dictionaries and private publication notice context."""

import json
from copy import deepcopy
from unittest import defaultTestLoader
from unittest.mock import patch
from uuid import uuid4

from django.db import connection
from django.test import SimpleTestCase, TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from jsonschema import Draft202012Validator, FormatChecker

from access import clock
from access.context import OperationContext
from access.contracts import contract
from access.errors import AccessError
from access.models import Area, AuditEvent, Grant, Membership, User
from maestras import draft_services, impact_queries
from maestras.authorization import can_publish
from maestras.field_metadata import apply_metadata, project_fields
from maestras.models import (
    Draft,
    FieldDependency,
    ResponsibilityDesignation,
    SchemaSnapshot,
    Version,
)
from notifications.models import Notification
from tests import test_maestras as fixtures


def affected_master_regressions():
    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_maestras.MasterTests.test_explicit_validation_responsibility_and_atomic_publication",
            "tests.test_maestras.MasterTests.test_publish_retry_payload_binding_and_immutable_period_copy",
            "tests.test_maestras.MasterTests.test_retired_field_preserves_old_schema_and_values_and_checks_consumers",
            "tests.test_maestras.MasterTests.test_notice_list_count_and_mark_hide_revoked_resource",
            "tests.test_maestras.MasterTests.test_http_contract_projection_filters_csrf_and_validation",
            "tests.test_master_responsibilities.MasterResponsibilityTests.test_secondary_designated_publisher_needs_publish_and_notice_still_targets_only_actor",
            "tests.test_master_comparison.MasterComparisonTests.test_counts_changes_null_empty_pagination_and_shared_contract",
            "tests.test_notifications.NotificationTests",
        ]
    )


def expanded_refinement_cases():
    return defaultTestLoader.loadTestsFromNames(
        [
            "tests.test_master_refinements.MasterRefinementTests.test_http_metadata_only_add_patch_password_permissions_and_invalid_values",
            "tests.test_master_refinements.MasterRefinementTests.test_impact_rejects_bad_stale_foreign_and_concurrent_authority_or_dependencies",
            "tests.test_master_refinements.MasterRefinementTests.test_publication_checks_late_incompatible_dependencies_and_retry_is_immutable",
        ]
    )


class FieldMetadataValidationTests(SimpleTestCase):
    def test_nullable_bounded_text_and_legacy_projection_do_not_mutate_input(self):
        field = {"id": str(uuid4()), "label": "Sintético"}
        before = deepcopy(field)
        projected = project_fields([field])[0]
        self.assertEqual(field, before)
        self.assertEqual(
            [projected[key] for key in ("description", "format_hint", "example")], [None] * 3
        )
        apply_metadata(
            field, {"description": "  Descripción sintética  ", "example": "Ejemplo sintético"}
        )
        self.assertEqual(field["description"], "Descripción sintética")
        apply_metadata(field, {"description": None})
        self.assertNotIn("description", field)
        self.assertEqual(field["example"], "Ejemplo sintético")
        for key, maximum in (("description", 500), ("format_hint", 200), ("example", 200)):
            apply_metadata({}, {key: "a" * maximum})
            for bad in ("a" * (maximum + 1), " ", "\ntext", "text\x00", 1, True):
                with self.assertRaises(AccessError):
                    apply_metadata({}, {key: bad})


@override_settings(ALLOWED_HOSTS=["testserver"])
class MasterRefinementTests(TransactionTestCase):
    values = fixtures.MasterTests.values
    add_row = fixtures.MasterTests.add_row

    def setUp(self):
        fixtures.MasterTests.setUp(self)
        self.impact_url = self.prefix + "/impact"

    def send(self, url, data, method="post", client=None):
        client = client or self.client
        return getattr(client, method)(
            url,
            json.dumps(data),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
        )

    def assert_schema(self, response, name):
        self.assertEqual(response.status_code, 200, response.content[:300])
        Draft202012Validator(
            {"$ref": "#/components/schemas/" + name, "components": contract()["components"]},
            format_checker=FormatChecker(),
        ).validate(response.json())
        return response.json()

    def validate_draft(self):
        self.draft, _ = draft_services.validate_draft(
            self.context, self.master.pk, self.draft.pk, {"expected_revision": self.draft.revision}
        )

    def publish(self, request_id=None):
        return fixtures.MasterTests.publish(self, request_id)

    def metadata(self, field_id, **changes):
        self.draft = draft_services.change_field(
            self.context,
            self.master.pk,
            self.draft.pk,
            {
                "expected_revision": self.draft.revision,
                "current_password": "Synthetic-Master-2026!",
                **changes,
            },
            field_id=field_id,
        )

    def test_dictionary_copy_on_write_legacy_version_keys_period_and_null_removal(self):
        self.add_row()
        self.validate_draft()
        version = self.publish()
        original = deepcopy(version.schema.fields)
        original_schema = version.schema_id
        self.master.refresh_from_db()
        self.draft = draft_services.create_draft(
            self.context,
            self.master.pk,
            {
                "expected_revision": self.master.revision,
                "period": "2026-11",
                "base_version_id": str(version.pk),
            },
        )
        values_before = list(self.draft.rows.values_list("values", flat=True))
        self.metadata(
            self.fields[0]["id"],
            description="  Clave sintética  ",
            format_hint="Texto",
            example="BACK-SINTETICO",
        )
        self.assertIsNone(self.draft.validated_revision)
        self.assertNotEqual(self.draft.schema_id, original_schema)
        version.schema.refresh_from_db()
        self.assertEqual(version.schema.fields, original)
        schema_with_metadata = self.draft.schema
        self.metadata(self.fields[0]["id"], description=None)
        self.assertNotIn("description", self.draft.schema.fields[0])
        self.assertEqual(self.draft.schema.fields[0]["example"], "BACK-SINTETICO")
        schema_with_metadata.refresh_from_db()
        self.assertEqual(schema_with_metadata.fields[0]["description"], "Clave sintética")
        self.metadata(self.fields[1]["id"], format_hint="YYYYMM")
        self.assertTrue(self.draft.schema.fields[0]["is_key"])
        self.assertEqual(self.draft.schema.fields[1]["source_name"], "Periodo")
        self.assertEqual(list(self.draft.rows.values_list("values", flat=True)), values_before)
        response = self.client.get(f"/api/v1/masters/{self.master.pk}/versions/{version.pk}")
        payload = self.assert_schema(response, "MasterVersionDetail")
        self.assertIsNone(payload["schema"]["fields"][0]["description"])
        version.schema.refresh_from_db()
        self.assertEqual(version.schema.fields, original)

    def test_http_metadata_only_add_patch_password_permissions_and_invalid_values(self):
        url = self.prefix + "/fields/" + self.fields[0]["id"]
        data = {
            "expected_revision": 0,
            "current_password": "Synthetic-Master-2026!",
            "description": "Descripción sintética",
        }
        response = self.send(url, data, "patch")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["schema"]["fields"][0]["description"], data["description"])
        data["expected_revision"] = 1
        self.assertEqual(
            self.send(url, {**data, "current_password": "incorrect"}, "patch").status_code, 403
        )
        for changes in (
            {"description": "bad\ntext"},
            {"description": "a" * 501},
            {"is_key": False},
        ):
            self.assertEqual(self.send(url, {**data, **changes}, "patch").status_code, 400)
        created = self.send(
            self.prefix + "/fields",
            {
                "expected_revision": 1,
                "current_password": "Synthetic-Master-2026!",
                "field": {
                    "label": "Campo sintético",
                    "source_name": "Nuevo_Sintetico",
                    "type": "string",
                    "is_key": False,
                    "description": "  Definición sintética  ",
                    "format_hint": None,
                    "example": "Ejemplo sintético",
                },
            },
        )
        self.assertEqual(created.status_code, 200)
        self.assertEqual(
            created.json()["schema"]["fields"][-1]["description"], "Definición sintética"
        )
        self.assertIsNone(created.json()["schema"]["fields"][-1]["format_hint"])
        self.assertEqual(self.send(url, data, "patch").status_code, 409)
        Grant.objects.filter(user=self.user, capability="masters.structure").update(
            revoked_at=clock.now()
        )
        self.assertEqual(self.send(url, data, "patch").status_code, 404)

    def test_impact_dedup_totals_before_page_missing_and_retired_labels(self):
        retired = deepcopy(self.draft.schema.fields)
        retired[2]["retired"] = True
        self.draft.schema = SchemaSnapshot.objects.create(master=self.master, fields=retired)
        self.draft.save(update_fields=["schema"])
        absent = uuid4()
        for field, consumer in (
            (self.fields[0]["id"], "consumer-a"),
            (self.fields[0]["id"], "consumer-a"),
            (self.fields[0]["id"], "consumer-b"),
            (self.fields[2]["id"], "consumer-a"),
            (absent, "consumer-c"),
        ):
            FieldDependency.objects.create(
                master=self.master, field_id=field, consumer_code=consumer
            )
        FieldDependency.objects.create(
            master=self.master, field_id=absent, consumer_code="inactive", active=False
        )
        before = (Draft.objects.count(), SchemaSnapshot.objects.count(), AuditEvent.objects.count())
        data = self.assert_schema(
            self.client.get(self.impact_url + "?expected_revision=0&page_size=2"),
            "MasterDraftImpactPage",
        )
        self.assertEqual(
            (
                data["consumer_count"],
                data["dependency_count"],
                data["incompatible_count"],
                data["count"],
            ),
            (3, 4, 2, 4),
        )
        later = self.assert_schema(self.client.get(data["next"]), "MasterDraftImpactPage")
        rows = data["results"] + later["results"]
        self.assertIsNone(
            next(item for item in rows if item["field_id"] == str(absent))["field_label"]
        )
        self.assertEqual(
            next(item for item in rows if item["field_id"] == self.fields[2]["id"])["field_label"],
            self.fields[2]["label"],
        )
        self.assertEqual(
            before,
            (Draft.objects.count(), SchemaSnapshot.objects.count(), AuditEvent.objects.count()),
        )

    def test_impact_rejects_bad_stale_foreign_and_concurrent_authority_or_dependencies(self):
        for query in (
            "",
            "?expected_revision=1",
            "?expected_revision=-1",
            "?expected_revision=0&expected_revision=0",
            "?expected_revision=0&page_size=101",
            "?expected_revision=0&unknown=x",
        ):
            self.assertEqual(
                self.client.get(self.impact_url + query).status_code,
                409 if query == "?expected_revision=1" else 400,
            )
        self.assertEqual(
            self.client.get(
                self.impact_url.replace(str(self.draft.pk), str(uuid4())) + "?expected_revision=0"
            ).status_code,
            404,
        )
        original = impact_queries.dependency_state
        calls = 0

        def change(pairs):
            nonlocal calls
            result = original(pairs)
            calls += 1
            if calls == 1:
                FieldDependency.objects.create(
                    master=self.master, field_id=self.fields[0]["id"], consumer_code="new-consumer"
                )
            return result

        with patch.object(impact_queries, "dependency_state", side_effect=change):
            self.assertEqual(
                self.client.get(self.impact_url + "?expected_revision=0").status_code, 409
            )

        def revoke(pairs):
            result = original(pairs)
            Grant.objects.filter(user=self.user, capability="masters.structure").update(
                revoked_at=clock.now()
            )
            return result

        with patch.object(impact_queries, "dependency_state", side_effect=revoke):
            self.assertEqual(
                self.client.get(self.impact_url + "?expected_revision=0").status_code, 404
            )
        Grant.objects.filter(user=self.user, capability="masters.read").update(
            revoked_at=clock.now()
        )
        self.assertEqual(self.client.get(self.impact_url + "?expected_revision=0").status_code, 404)

    def test_publication_checks_late_incompatible_dependencies_and_retry_is_immutable(self):
        self.metadata(self.fields[2]["id"], retired=True)
        self.validate_draft()
        missing = FieldDependency.objects.create(
            master=self.master, field_id=uuid4(), consumer_code="registered-synthetic"
        )
        with self.assertRaises(AccessError) as error:
            self.publish()
        self.assertEqual(error.exception.status, 409)
        self.assertFalse(Version.objects.exists())
        self.assertFalse(Notification.objects.exists())
        missing.field_id = self.fields[2]["id"]
        missing.save(update_fields=["field_id"])
        with self.assertRaises(AccessError) as error:
            self.publish()
        self.assertEqual(error.exception.status, 409)
        missing.active = False
        missing.save(update_fields=["active"])
        request_id = uuid4()
        version = self.publish(request_id)
        missing.active = True
        missing.save(update_fields=["active"])
        self.assertEqual(self.publish(request_id).pk, version.pk)
        self.assertEqual(Version.objects.count(), 1)

    def test_can_publish_flag_requires_actual_capabilities_designation_and_validated_revision(self):
        response = self.send(self.prefix + "/validate", {"expected_revision": 0})
        self.assertTrue(response.json()["can_publish"])
        ResponsibilityDesignation.objects.filter(master=self.master, responsible=self.user).update(
            ended_at=clock.now()
        )
        self.assertFalse(
            self.send(self.prefix + "/validate", {"expected_revision": 0}).json()["can_publish"]
        )
        ResponsibilityDesignation.objects.create(master=self.master, responsible=self.user)
        Grant.objects.filter(user=self.user, capability="masters.publish").update(
            revoked_at=clock.now()
        )
        self.assertFalse(
            self.send(self.prefix + "/validate", {"expected_revision": 0}).json()["can_publish"]
        )
        area = Area.objects.create(scope=self.scope, code="REFINE-SYN", name="Roles sintéticos")
        for role in ("viewer", "operator", "supervisor", "administrator"):
            actor = User.objects.create_user(
                f"refine-{role}@tfm.test", scope=self.scope, status="active"
            )
            Membership.objects.create(user=actor, area=area, role=role, created_by=self.user)
            context = OperationContext(actor.pk, actor.session_epoch, uuid4())
            with self.assertRaises(AccessError):
                impact_queries.draft_impact(context, self.master.pk, self.draft.pk, 0, 1, 50)
            for capability in ("masters.read", "masters.structure"):
                Grant.objects.create(
                    user=actor,
                    scope=self.scope,
                    resource=self.master.resource,
                    capability=capability,
                    granted_by=self.user,
                )
            self.assertEqual(
                impact_queries.draft_impact(context, self.master.pk, self.draft.pk, 0, 1, 50)[
                    "count"
                ],
                0,
            )
            self.assertFalse(can_publish(context, self.master.pk, self.draft.pk))
            Grant.objects.create(
                user=actor,
                scope=self.scope,
                resource=self.master.resource,
                capability="masters.publish",
                granted_by=self.user,
            )
            self.assertFalse(can_publish(context, self.master.pk, self.draft.pk))
            ResponsibilityDesignation.objects.create(master=self.master, responsible=actor)
            self.assertTrue(can_publish(context, self.master.pk, self.draft.pk))

    def test_notice_context_batch_private_legacy_null_and_rows_unchanged(self):
        self.validate_draft()
        version = self.publish()
        original = list(Notification.objects.values())
        response = self.client.get("/api/v1/notifications")
        self.assert_schema(response, "NotificationsPage")
        context = response.json()["results"][0]["master_context"]
        self.assertEqual(
            context,
            {
                "master_id": str(self.master.pk),
                "master_name": self.master.resource.name,
                "period": "2026-10",
                "version_id": str(version.pk),
            },
        )
        self.assertEqual(list(Notification.objects.values()), original)
        notice = Notification.objects.first()
        before = []
        for _ in range(4):
            with CaptureQueriesContext(connection) as queries:
                self.client.get("/api/v1/notifications")
                before.append(len(queries))
            Notification.objects.create(
                owner=self.user,
                event_id=uuid4(),
                kind="master.published",
                resource_id=self.master.pk,
                target_url=notice.target_url,
                title="Legado",
                message="Texto estático",
            )
        self.assertTrue(all(value == before[0] for value in before))
        rows = self.client.get("/api/v1/notifications").json()["results"]
        self.assertEqual(sum(row["master_context"] is not None for row in rows), 1)
        Grant.objects.filter(user=self.user, capability="masters.read").update(
            revoked_at=clock.now()
        )
        self.assertEqual(self.client.get("/api/v1/notifications").json()["count"], 0)
