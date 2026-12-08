"""Column-filter semantics, physical source identity and area-specific activity roles."""

import json
from unittest.mock import patch
from uuid import uuid4

from django.db import connection
from django.test import SimpleTestCase, TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext

from access import clock
from access.errors import AccessError
from access.models import Area, Grant, Membership, Scope, User
from maestras import draft_services, import_services
from maestras.models import ResponsibilityDesignation
from maestras.publication_services import publish_draft
from maestras.row_filters import column_filters
from tests import test_maestras as fixtures
from tests import test_master_source_reads as source_fixtures


class ColumnFilterValidationTests(SimpleTestCase):
    def setUp(self):
        self.ids = [str(uuid4()) for _ in range(21)]
        self.fields = [{"id": pk, "retired": False} for pk in self.ids]

    def test_valid_multiple_and_blank_text_filters(self):
        value = {self.ids[0]: "  Alpha ", self.ids[1]: ""}
        self.assertEqual(column_filters(json.dumps(value), self.fields), {self.ids[0]: "Alpha"})
        self.assertEqual(column_filters(None, self.fields), {})

    def test_boolean_nonstring_duplicate_unknown_and_retired_fields_are_rejected(self):
        retired = {"id": str(uuid4()), "retired": True}
        for value in (
            "false",
            "[]",
            json.dumps({self.ids[0]: True}),
            json.dumps({self.ids[0]: None}),
            json.dumps({self.ids[0]: 1}),
            '{"' + self.ids[0] + '":"first","' + self.ids[0] + '":"second"}',
            json.dumps({str(uuid4()): "unknown"}),
            json.dumps({retired["id"]: "retired"}),
        ):
            with self.assertRaises(AccessError) as error:
                column_filters(value, [*self.fields, retired])
            self.assertEqual(error.exception.status, 400)

    def test_column_count_text_and_raw_bytes_limits(self):
        self.assertEqual(
            len(column_filters(json.dumps({pk: "x" for pk in self.ids[:20]}), self.fields)), 20
        )
        for value in (
            json.dumps({pk: "x" for pk in self.ids}),
            json.dumps({self.ids[0]: "x" * 151}),
        ):
            with self.assertRaises(AccessError):
                column_filters(value, self.fields)
        with patch("maestras.row_filters.json.loads", side_effect=AssertionError("Parser reached")):
            with self.assertRaises(AccessError):
                column_filters(" " * 8193, self.fields)


@override_settings(ALLOWED_HOSTS=["testserver"])
class MasterColumnFilterTests(TransactionTestCase):
    def setUp(self):
        fixtures.MasterTests.setUp(self)
        for key, extra in (
            ("A-ONE", "Keep alpha"),
            ("A-TWO", "Keep beta"),
            ("A-THREE", "Drop alpha"),
            ("B-FOUR", "Keep alpha"),
        ):
            self.draft, _ = draft_services.change_row(
                self.context,
                self.master.pk,
                self.draft.pk,
                {
                    "expected_revision": self.draft.revision,
                    "values": {self.fields[0]["id"]: key, self.fields[2]["id"]: extra},
                },
            )

    def params(self):
        return {
            "column_filters": json.dumps(
                {self.fields[0]["id"]: "a-", self.fields[2]["id"]: "keep"}
            ),
            "page_size": 1,
            "q": "Keep",
        }

    def assert_filtered(self, url):
        response = self.client.get(url, self.params())
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["count"], 2)
        self.assertEqual(len(response.json()["results"]), 1)
        following = self.client.get(response.json()["next"])
        self.assertEqual(following.status_code, 200, following.content)
        self.assertEqual(following.json()["count"], 2)
        self.assertIsNone(following.json()["next"])
        return response

    def test_draft_and_version_filter_and_before_pagination_and_keep_q(self):
        with CaptureQueriesContext(connection) as captured:
            self.assert_filtered(self.prefix + "/rows")
        self.assertTrue(
            any("->>" in entry["sql"] and "LIMIT" in entry["sql"] for entry in captured)
        )
        self.draft, _ = draft_services.validate_draft(
            self.context, self.master.pk, self.draft.pk, {"expected_revision": self.draft.revision}
        )
        version = publish_draft(
            self.context,
            self.master.pk,
            self.draft.pk,
            {
                "expected_revision": self.draft.revision,
                "period": self.draft.period,
                "request_id": str(uuid4()),
                "reason": "Synthetic filter version",
            },
        )
        self.assert_filtered(f"/api/v1/masters/{self.master.pk}/versions/{version.pk}/rows")
        self.assertEqual(self.client.get(self.prefix + "/rows", {"q": "B-FOUR"}).json()["count"], 1)

    def test_staging_filters_combine_with_issue_and_do_not_change_staging(self):
        content = fixtures.MasterTests.csv(
            self,
            [
                ["A-ONE", "202610", "Keep alpha"],
                ["A-ONE", "202610", "Keep beta"],
                ["A-THREE", "202610", "Drop alpha"],
                ["B-FOUR", "202610", "Keep alpha"],
            ],
        )
        preview = import_services.create_preview(
            self.context,
            self.master.pk,
            self.draft.pk,
            {"expected_revision": self.draft.revision, "mode": "replace"},
            content=content,
            file_format="csv",
        )
        before = list(preview.rows.order_by("pk").values())
        url = self.prefix + f"/imports/{preview.pk}/rows"
        self.assert_filtered(url)
        response = self.client.get(url, {**self.params(), "issue": "error"})
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["count"], 2)
        self.assertEqual(list(preview.rows.order_by("pk").values()), before)

    def test_schema_bound_filters_and_read_revocation(self):
        for query in (
            {"column_filters": json.dumps({str(uuid4()): "unknown"})},
            {"column_filters": "false"},
        ):
            self.assertEqual(self.client.get(self.prefix + "/rows", query).status_code, 400)
        Grant.objects.filter(user=self.user, capability="masters.read").update(
            revoked_at=clock.now()
        )
        self.assertEqual(self.client.get(self.prefix + "/rows", self.params()).status_code, 404)


@override_settings(ALLOWED_HOSTS=["testserver"])
class SourceColumnFilterTests(TransactionTestCase):
    def setUp(self):
        source_fixtures.MasterSourceReadTests.setUp(self)

    def test_source_filter_preserves_physical_number_uuid_and_pagination(self):
        all_rows = self.client.get(self.url + "/rows").json()["results"]
        fields = self.source.schema.fields
        values = {fields[0]["id"]: "back-", fields[2]["id"]: "second"}
        before = self.source.sha256
        response = self.client.get(
            self.url + "/rows",
            {"column_filters": json.dumps(values), "q": "BACK-B", "page_size": 1},
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["count"], 1)
        self.assertEqual(response.json()["results"], [all_rows[1]])
        self.assertEqual(response.json()["results"][0]["source_row_number"], 3)
        self.source.refresh_from_db()
        self.assertEqual(self.source.sha256, before)
        params = {"column_filters": json.dumps({fields[0]["id"]: "BACK"}), "page_size": 1}
        first = self.client.get(self.url + "/rows", params).json()
        second = self.client.get(first["next"]).json()
        self.assertEqual(second["results"], [all_rows[1]])
        self.assertEqual(second["count"], 3)

    def test_invalid_source_filter_never_opens_file(self):
        with patch("maestras.source_queries.read_original") as reader:
            self.assertEqual(
                self.client.get(
                    self.url + "/rows", {"column_filters": json.dumps({str(uuid4()): "invalid"})}
                ).status_code,
                400,
            )
            reader.assert_not_called()


@override_settings(ALLOWED_HOSTS=["testserver"])
class MasterActivityRoleTests(TransactionTestCase):
    def setUp(self):
        fixtures.MasterTests.setUp(self)
        self.area = Area.objects.create(
            scope=self.scope, code="ACT", name="Synthetic activity area"
        )

    def test_activity_gate_actual_area_roles_and_signal_not_responsibility_or_grants(self):
        path = f"/api/v1/masters/{self.master.pk}"
        # The fixture is responsible with all masters capabilities, but no area role.
        self.assertFalse(self.client.get(path).json()["can_view_activity"])
        self.assertEqual(self.client.get(path + "/events").status_code, 404)
        membership = Membership.objects.create(
            user=self.user, area=self.area, role="viewer", created_by=self.user
        )
        for role in ("viewer", "operator", None, "supervisor", "administrator"):
            membership.role = role
            membership.save(update_fields=["role"])
            allowed = role in ("supervisor", "administrator")
            self.assertEqual(self.client.get(path).json()["can_view_activity"], allowed)
            if role == "supervisor":
                entry = next(
                    row
                    for row in self.client.get("/api/v1/masters").json()["results"]
                    if row["id"] == str(self.master.pk)
                )
                self.assertEqual(entry["can_view_activity"], allowed)
            self.assertEqual(self.client.get(path + "/events").status_code, 200 if allowed else 404)
        membership.ended_at = clock.now()
        membership.save(update_fields=["ended_at"])
        self.assertEqual(self.client.get(path + "/events").status_code, 404)
        other = Area.objects.create(
            scope=Scope.objects.create(name="Other role area"), code="OTHER", name="Other"
        )
        Membership.objects.create(
            user=self.user, area=other, role="administrator", created_by=self.user
        )
        self.assertFalse(self.client.get(path).json()["can_view_activity"])

    def test_role_without_resource_read_and_secondary_area_are_checked(self):
        self.user.scope = Scope.objects.create(name="Different primary scope")
        self.user.save(update_fields=["scope"])
        Membership.objects.create(
            user=self.user, area=self.area, role="supervisor", created_by=self.user
        )
        path = f"/api/v1/masters/{self.master.pk}"
        self.assertTrue(self.client.get(path).json()["can_view_activity"])
        Grant.objects.filter(user=self.user, capability="masters.read").update(
            revoked_at=clock.now()
        )
        self.assertEqual(self.client.get(path + "/events").status_code, 404)

    def test_responsibility_role_is_current_area_nullable_and_bulk_without_email(self):
        people = [
            User.objects.create_user(
                f"role-list-{index}@tfm.test",
                scope=self.scope,
                status="active",
                display_name=f"Synthetic person {index}",
            )
            for index in range(5)
        ]
        for user in people:
            ResponsibilityDesignation.objects.create(master=self.master, responsible=user)
        member = Membership.objects.create(
            user=people[0], area=self.area, role="operator", created_by=self.user
        )
        url = f"/api/v1/masters/{self.master.pk}/responsibilities"
        with CaptureQueriesContext(connection) as small:
            initial = self.client.get(url)
        self.assertEqual(initial.status_code, 200, initial.content)
        rows = {entry["responsible"]["id"]: entry for entry in initial.json()["assignments"]}
        self.assertEqual(rows[str(people[0].pk)]["role"], "operator")
        self.assertIsNone(rows[str(people[1].pk)]["role"])
        self.assertNotIn("@tfm.test", initial.content.decode())
        member.ended_at = clock.now()
        member.save(update_fields=["ended_at"])
        self.assertIsNone(
            next(
                row
                for row in self.client.get(url).json()["assignments"]
                if row["responsible"]["id"] == str(people[0].pk)
            )["role"]
        )
        for user in people:
            Membership.objects.get_or_create(
                user=user,
                area=self.area,
                ended_at__isnull=True,
                defaults={"role": "administrator", "created_by": self.user},
            )
        for index in range(5):
            user = User.objects.create_user(
                f"more-role-list-{index}@tfm.test",
                scope=self.scope,
                status="active",
                display_name=f"Extra synthetic {index}",
            )
            ResponsibilityDesignation.objects.create(master=self.master, responsible=user)
            Membership.objects.create(
                user=user, area=self.area, role="supervisor", created_by=self.user
            )
        with CaptureQueriesContext(connection) as many:
            response = self.client.get(url)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(len(response.json()["assignments"]), 11)
        self.assertEqual(len(small), len(many))
