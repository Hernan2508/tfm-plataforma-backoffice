"""Synthetic PostgreSQL checks for bounded and currently authorized Home metadata."""

from unittest.mock import patch
from uuid import uuid4

from django.db import connection
from django.test import TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from jsonschema import Draft202012Validator, FormatChecker

from access import clock
from access.contracts import contract
from access.errors import AccessError
from access.models import Grant, Master, Scope, User
from maestras import home_queries
from maestras.models import Draft, ImportPreview, Maestra, ResponsibilityDesignation, Version
from tests import test_maestras as fixtures


@override_settings(ALLOWED_HOSTS=["testserver"])
class MasterHomeTests(TransactionTestCase):
    def setUp(self):
        fixtures.MasterTests.setUp(self)
        self.url = "/api/v1/masters/home-summary"

    def make_draft(self, **changes):
        return Draft.objects.create(
            **{
                "master": self.master,
                "schema": self.draft.schema,
                "period": "2026-10",
                "created_by": self.user,
                "validation_summary": self.draft.validation_summary,
                **changes,
            }
        )

    def preview(self, **changes):
        return ImportPreview.objects.create(
            **{
                "draft": self.draft,
                "schema": self.draft.schema,
                "draft_revision": self.draft.revision,
                "created_by": self.user,
                "summary": self.draft.validation_summary,
                **changes,
            }
        )

    def version(self, number):
        return Version.objects.create(
            master=self.master,
            schema=self.draft.schema,
            period="2026-10",
            version_number=number,
            source_draft=self.draft,
            source_revision=0,
            row_count=0,
            published_by=self.user,
            reason="Synthetic Home",
            request_id=uuid4(),
            request_fingerprint="a" * 64,
            validation_summary=self.draft.validation_summary,
        )

    def revoke(self, capability):
        Grant.objects.filter(user=self.user, capability="masters." + capability).update(
            revoked_at=clock.now()
        )

    def test_contract_counts_limits_order_dedup_and_no_cell_queries(self):
        moment = clock.now()
        Draft.objects.filter(pk=self.draft.pk).update(created_at=moment, updated_at=moment)
        drafts = [self.draft] + [self.make_draft(created_at=moment) for _ in range(4)]
        for _ in range(5):
            self.preview()
        for number in range(1, 6):
            self.version(number)
        with CaptureQueriesContext(connection) as captured:
            response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        result = response.json()
        schema = {
            "$ref": "#/components/schemas/MasterHomeSummary",
            "components": contract()["components"],
        }
        Draft202012Validator(schema, format_checker=FormatChecker()).validate(result)
        self.assertEqual(result["readable_masters_total"], 1)
        for section in ("drafts", "imports", "recent_versions"):
            self.assertEqual(result[section]["total"], 5)
            self.assertEqual(len(result[section]["items"]), 3)
        self.assertEqual(
            [item["id"] for item in result["drafts"]["items"]],
            sorted((str(item.pk) for item in drafts), reverse=True)[:3],
        )
        self.assertTrue(
            all(item["relationship"] == "creator" for item in result["drafts"]["items"])
        )
        sql = " ".join(item["sql"].lower() for item in captured)
        for forbidden in (
            "maestras_draftrow",
            "maestras_versionrow",
            "maestras_importrow",
            "sourcefile",
            "access_auditevent",
        ):
            self.assertNotIn(forbidden, sql)
        self.assertLess(len(captured), 35)

    def test_no_read_or_no_grants_returns_empty_and_no_parameters(self):
        self.preview()
        self.version(1)
        self.revoke("read")
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Cache-Control"], "no-store")
        self.assertEqual(
            response.json(),
            {
                "readable_masters_total": 0,
                **{
                    key: {"total": 0, "items": []}
                    for key in ("drafts", "imports", "recent_versions")
                },
            },
        )
        for query in ("?page=1", "?q=x&q=y"):
            self.assertEqual(self.client.get(self.url + query).status_code, 400)
        Grant.objects.filter(user=self.user).update(revoked_at=clock.now())
        self.assertEqual(self.client.get(self.url).json(), response.json())

    def test_responsibility_requires_capability_and_creator_requires_edit(self):
        other = User.objects.create_user("other-home@tfm.test", scope=self.scope, status="active")
        shared = self.make_draft(created_by=other)
        self.revoke("edit")
        result = home_queries.home_summary(self.context)
        self.assertEqual(result["drafts"]["total"], 2)
        self.assertEqual(
            next(item for item in result["drafts"]["items"] if item["id"] == str(shared.pk))[
                "relationship"
            ],
            "responsible",
        )
        ResponsibilityDesignation.objects.filter(responsible=self.user).update(ended_at=clock.now())
        self.assertEqual(home_queries.home_summary(self.context)["drafts"]["total"], 0)
        self.revoke("publish")
        ResponsibilityDesignation.objects.create(master=self.master, responsible=self.user)
        self.assertEqual(home_queries.home_summary(self.context)["drafts"]["total"], 0)

    def test_import_stale_ownership_status_and_parent_status(self):
        other = User.objects.create_user("import-home@tfm.test", scope=self.scope, status="active")
        stale = self.preview(draft_revision=2)
        self.preview(created_by=other)
        self.preview(status="confirmed")
        closed = self.make_draft(status="published")
        self.preview(draft=closed)
        result = home_queries.home_summary(self.context)
        self.assertEqual(result["imports"]["total"], 1)
        self.assertEqual(result["imports"]["items"][0]["id"], str(stale.pk))
        self.assertTrue(result["imports"]["items"][0]["is_stale"])
        self.revoke("import")
        self.assertEqual(home_queries.home_summary(self.context)["imports"]["total"], 0)

    def test_foreign_scope_and_catalog_only_resources_are_not_counted(self):
        scope = Scope.objects.create(name="Home foreign synthetic")
        resource = Master.objects.create(scope=scope, name="Hidden synthetic")
        Maestra.objects.create(resource=resource, scope_id=scope.pk, kind="matriz_unica")
        Master.objects.create(scope=self.scope, name="Catalog only synthetic")
        Grant.objects.create(
            user=self.user,
            scope=self.scope,
            capability="masters.read",
            granted_by=self.user,
            reason="Home synthetic",
        )
        result = home_queries.home_summary(self.context)
        self.assertEqual(result["readable_masters_total"], 1)
        self.assertNotIn("Hidden synthetic", str(result))

    def test_revocation_during_read_recomputes_and_session_revocation_fails(self):
        collect = home_queries.collect
        calls = 0

        def revoke_after_read(actor, state):
            nonlocal calls
            result = collect(actor, state)
            calls += 1
            if calls == 1:
                self.revoke("read")
            return result

        with patch.object(home_queries, "collect", side_effect=revoke_after_read):
            result = home_queries.home_summary(self.context)
        self.assertEqual(calls, 2)
        self.assertEqual(result["readable_masters_total"], 0)
        self.assertEqual(result["drafts"]["total"], 0)
        self.user.session_epoch += 1
        self.user.save(update_fields=["session_epoch"])
        with self.assertRaises(AccessError) as error:
            home_queries.home_summary(self.context)
        self.assertEqual(error.exception.code, "not_authenticated")

    def test_query_count_is_bounded_as_work_grows(self):
        with CaptureQueriesContext(connection) as initial:
            home_queries.home_summary(self.context)
        for _ in range(8):
            self.make_draft()
        with CaptureQueriesContext(connection) as grown:
            home_queries.home_summary(self.context)
        self.assertEqual(len(initial), len(grown))

    def test_resource_scope_change_during_read_revalidates_access(self):
        scope = Scope.objects.create(name="Moved Home synthetic")
        collect = home_queries.collect
        calls = 0

        def move_after_read(actor, state):
            nonlocal calls
            result = collect(actor, state)
            calls += 1
            if calls == 1:
                Master.objects.filter(pk=self.master.pk).update(scope=scope)
            return result

        with patch.object(home_queries, "collect", side_effect=move_after_read):
            result = home_queries.home_summary(self.context)
        self.assertEqual(calls, 2)
        self.assertEqual(result["readable_masters_total"], 0)
        self.assertEqual(result["drafts"]["total"], 0)
