"""Synthetic daily Personal replicas, retained duplicates and immutable provenance."""

import csv
import io
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4, uuid5

from django.db import close_old_connections, connection, transaction
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase, override_settings

from access.errors import AccessError
from access.models import Grant
from maestras import (
    batch_services,
    comparison_queries,
    csv_source_services,
    draft_services,
    import_services,
    job_operations,
)
from maestras.csv_preparation_rules import inspect_csv
from maestras.models import Draft, ImportPreview, ImportRow, SourceFile
from maestras.personal_schema import HEADERS
from maestras.publication_services import publish_draft
from maestras.quality_rules import descriptor
from maestras.source_services import prepare_catalog
from maestras.source_storage import read_original
from maestras.validation import fields_from_headers, key_hash, period_value
from tests import test_csv_source_registration as registration_fixtures


@override_settings(ALLOWED_HOSTS=["testserver"])
class PersonalDailyTests(TransactionTestCase):
    post = registration_fixtures.CsvSourceRegistrationTests.post

    def setUp(self):
        registration_fixtures.CsvSourceRegistrationTests.setUp(self)
        self.monthly = self.master
        self.master = prepare_catalog(
            self.scope.pk,
            self.user.pk,
            kind="personal",
            name="Personal QA sintético",
            actor_id=self.user.pk,
            synthetic=True,
        )
        for capability in ("read", "edit", "import", "structure", "publish", "export"):
            Grant.objects.create(
                user=self.user,
                scope=self.scope,
                resource_id=self.master.pk,
                capability="masters." + capability,
                granted_by=self.user,
            )
        self.fields = self.master.initial_schema.fields
        self.ids = {f["source_name"]: f["id"] for f in self.fields}
        self.url = f"/api/v1/masters/{self.master.pk}/csv-sources"

    def data(self):
        self.master.refresh_from_db()
        return {
            "expected_revision": self.master.revision,
            "period": "2026-04-28",
            "request_id": str(uuid4()),
        }

    def csv(self, records, headers=HEADERS):
        output = io.StringIO(newline="")
        writer = csv.writer(output, lineterminator="\r\n")
        writer.writerow(headers)
        for record in records:
            writer.writerow([record.get(name, "") for name in headers])
        return output.getvalue().encode("utf-8")

    def register(self, records, acknowledge=False):
        data = self.data()
        if acknowledge:
            data["acknowledge_warnings"] = "true"
        response = self.post(self.csv(records), data)
        self.assertEqual(response.status_code, 201, response.content)
        return SourceFile.objects.get(pk=response.json()["source"]["id"])

    def draft(self, **extra):
        self.master.refresh_from_db()
        return draft_services.create_draft(
            self.context,
            self.master.pk,
            {
                "expected_revision": self.master.revision,
                "period": "2026-04-28",
                **extra,
            },
        )

    def test_schema_calendar_and_period_kinds_are_strict(self):
        self.assertEqual(len(self.fields), 39)
        self.assertEqual([f["source_name"] for f in self.fields], list(HEADERS))
        self.assertFalse(any(f["is_key"] for f in self.fields))
        self.assertEqual([f["source_name"] for f in self.fields if f.get("is_period")], ["Fecha"])
        self.assertEqual(descriptor(self.fields)["engine_version"], 3)
        self.assertEqual(period_value("2024-02-29", "personal"), "2024-02-29")
        for kind, invalid in [
            ("personal", "2026-04"),
            ("personal", "2026-02-30"),
            ("personal", "0000-01-01"),
            ("matriz_unica", "2026-04-28"),
            ("backs_agrupados", "2026-04-28"),
        ]:
            with self.subTest(kind=kind, invalid=invalid), self.assertRaises(AccessError):
                period_value(invalid, kind)
        ordinary = fields_from_headers(
            uuid4(), "backs_agrupados", ["Back_Office_BA", "Periodo", "Fecha"]
        )
        self.assertFalse(
            next(f for f in ordinary if f["source_name"] == "Fecha").get("is_period", False)
        )

    def test_valid_source_preserves_leading_zeros_raw_bytes_and_optional_blanks(self):
        content = self.csv(
            [{"Fecha": "20260428", "DNI": "00123", "APELLIDOSYNOMBRES": " QA SINTÉTICO "}]
        )
        before = (Draft.objects.count(), ImportPreview.objects.count(), ImportRow.objects.count())
        response = self.post(content)
        self.assertEqual(response.status_code, 201, response.content)
        result = response.json()
        self.assertEqual(
            result["summary"],
            {"row_count": 1, "error_count": 0, "warning_count": 0, "is_valid": True},
        )
        source = SourceFile.objects.get(pk=result["source"]["id"])
        self.assertEqual(source.original_period, "20260428")
        self.assertEqual(read_original(source), content)
        self.assertEqual(
            (Draft.objects.count(), ImportPreview.objects.count(), ImportRow.objects.count()),
            before,
        )
        rows = self.client.get(f"/api/v1/masters/{self.master.pk}/sources/{source.pk}/rows").json()
        self.assertEqual(rows["results"][0]["values"][self.ids["DNI"]], "00123")
        self.assertEqual(rows["results"][0]["id"], str(uuid5(source.pk, "2")))
        self.assertTrue(
            next(f for f in rows["schema"]["fields"] if f["source_name"] == "Fecha")["is_period"]
        )

    def test_repeated_dni_and_identical_rows_warn_but_register_all_after_ack(self):
        content = self.csv([{"Fecha": "20260428", "DNI": "00001"}] * 125)
        before = SourceFile.objects.count()
        response = self.post(content)
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["status"], "review_required")
        self.assertEqual(SourceFile.objects.count(), before)
        self.assertEqual(result["summary"]["warning_count"], 248)
        self.assertEqual(result["observation_summary"]["affected_record_count"], 125)
        for group in result["observation_summary"]["groups"]:
            self.assertEqual((group["record_count"], group["occurrence_count"]), (125, 124))
            self.assertLessEqual(len(group["row_numbers"]), 10)
        data = self.data()
        data["acknowledge_warnings"] = "true"
        accepted = self.post(content, data)
        self.assertEqual(accepted.status_code, 201, accepted.content)
        self.assertEqual(accepted.json()["source"]["row_count"], 125)

    def test_invalid_date_or_headers_never_persist_work_or_original(self):
        before = (SourceFile.objects.count(), Draft.objects.count(), ImportPreview.objects.count())
        for value in ("", "20260230", "20260427", "2026-04-28", " 20260428"):
            with self.subTest(value=value):
                response = self.post(self.csv([{"Fecha": value}]))
                self.assertEqual(response.status_code, 200, response.content)
                self.assertEqual(response.json()["status"], "rejected")
                self.assertEqual(response.json()["summary"]["error_count"], 1)
        response = self.post(self.csv([], HEADERS[:-1]))
        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            (SourceFile.objects.count(), Draft.objects.count(), ImportPreview.objects.count()),
            before,
        )

    def test_manual_duplicate_rows_edit_batch_publish_and_copy_keep_technical_identity(self):
        draft = self.draft()
        rows = []
        for _ in range(2):
            draft, row = draft_services.change_row(
                self.context,
                self.master.pk,
                draft.pk,
                {"expected_revision": draft.revision, "values": {self.ids["DNI"]: "00001"}},
            )
            rows.append(row)
        self.assertNotEqual(rows[0].key_hash, rows[1].key_hash)
        self.assertEqual(draft.validation_summary["error_count"], 0)
        before_hash = rows[0].key_hash
        draft, row = draft_services.change_row(
            self.context,
            self.master.pk,
            draft.pk,
            {"expected_revision": draft.revision, "values": {self.ids["CARGO"]: "QA"}},
            row_id=rows[0].row_id,
        )
        self.assertEqual(row.key_hash, before_hash)
        self.assertEqual(row.values[self.ids["Fecha"]], "20260428")
        draft_services.validate_draft(
            self.context, self.master.pk, draft.pk, {"expected_revision": draft.revision}
        )
        version = publish_draft(
            self.context,
            self.master.pk,
            draft.pk,
            {
                "expected_revision": draft.revision,
                "request_id": str(uuid4()),
                "period": draft.period,
                "reason": "Prueba sintética",
            },
        )
        copy = self.draft(base_version_id=str(version.pk), period="2026-04-29")
        self.assertEqual(
            list(copy.rows.order_by("pk").values_list("row_id", "key_hash")),
            list(version.rows.order_by("pk").values_list("row_id", "key_hash")),
        )
        self.assertTrue(all(r.values[self.ids["Fecha"]] == "20260429" for r in copy.rows.all()))
        self.assertTrue(all(r.values[self.ids["Fecha"]] == "20260428" for r in version.rows.all()))

    def test_import_exact_duplicate_source_confirm_keeps_every_row_and_identity(self):
        source = self.register([{"Fecha": "20260428", "DNI": "00001"}] * 3, True)
        draft = self.draft(source_id=str(source.pk))
        preview = import_services.create_preview(
            self.context,
            self.master.pk,
            draft.pk,
            {"expected_revision": draft.revision, "mode": "replace", "source_id": str(source.pk)},
        )
        self.assertEqual(preview.summary["error_count"], 0)
        self.assertEqual(preview.rows.count(), 3)
        self.assertEqual(
            set(preview.rows.values_list("row_id", flat=True)),
            {uuid5(source.pk, str(n)) for n in range(2, 5)},
        )
        _, final = import_services.confirm_preview(
            self.context,
            self.master.pk,
            draft.pk,
            preview.pk,
            {
                "expected_revision": preview.revision,
                "expected_draft_revision": draft.revision,
                "confirm_replace": True,
                "request_id": str(uuid4()),
            },
        )
        self.assertEqual(final.rows.count(), 3)
        self.assertEqual(len(set(final.rows.values_list("key_hash", flat=True))), 3)

    def test_date_cannot_be_modified_removed_or_supplied_as_client_metadata(self):
        draft = self.draft()
        with self.assertRaises(AccessError):
            draft_services.change_row(
                self.context,
                self.master.pk,
                draft.pk,
                {"expected_revision": 0, "values": {self.ids["Fecha"]: "20260429"}},
            )
        self.assertEqual(draft.rows.count(), 0)
        self.user.set_password("Personal-QA-2026!")
        self.user.save(update_fields=["password"])
        with self.assertRaises(AccessError):
            draft_services.change_field(
                self.context,
                self.master.pk,
                draft.pk,
                {
                    "expected_revision": draft.revision,
                    "current_password": "Personal-QA-2026!",
                    "retired": True,
                },
                field_id=self.ids["Fecha"],
            )
        with self.assertRaises(AccessError):
            draft_services.change_field(
                self.context,
                self.master.pk,
                draft.pk,
                {
                    "expected_revision": draft.revision,
                    "current_password": "Personal-QA-2026!",
                    "field": {
                        "source_name": "Extra",
                        "label": "Extra",
                        "type": "string",
                        "is_key": False,
                        "is_period": True,
                    },
                },
            )
        with self.assertRaises(AccessError):
            fields_from_headers(uuid4(), "personal", [*HEADERS, "Extra"])
        with self.assertRaises(AccessError):
            key_hash(self.fields, {})

    def test_daily_reads_filters_and_permission_revocation_are_resource_bound(self):
        first = self.draft()
        second = self.draft(period="2026-04-29")
        root = f"/api/v1/masters/{self.master.pk}"
        response = self.client.get(root + "/drafts?period=2026-04-28")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual([v["id"] for v in response.json()["results"]], [str(first.pk)])
        self.assertNotEqual(first.pk, second.pk)
        self.assertEqual(self.client.get(root + "/drafts?period=2026-04").status_code, 400)
        self.assertEqual(self.client.get(root).json()["period_granularity"], "day")
        Grant.objects.filter(
            user=self.user, resource_id=self.master.pk, capability="masters.read"
        ).delete()
        self.assertEqual(self.client.get(root).status_code, 404)

    def test_pure_diagnostics_ignore_empty_dni_and_use_exact_raw_row_equality(self):
        records = [
            {"Fecha": "20260428", "DNI": "", "CARGO": "QA"},
            {"Fecha": "20260428", "DNI": "", "CARGO": " QA"},
        ]
        rows, summary, _ = inspect_csv(self.csv(records), self.fields, "2026-04-28")
        self.assertEqual(summary["warning_count"], 0)
        self.assertNotEqual(rows[0].key_hash, rows[1].key_hash)

    def test_migration_widens_only_columns_and_preserves_monthly_rows(self):
        executor = MigrationExecutor(connection)
        target = [("maestras", "0008_source_version_archival")]
        executor.migrate(target)
        try:
            before = list(
                SourceFile.objects.filter(master=self.monthly).values(
                    "id", "period", "original_period", "sha256"
                )
            )
            executor = MigrationExecutor(connection)
            executor.migrate(executor.loader.graph.leaf_nodes())

            self.assertEqual(
                before,
                list(
                    SourceFile.objects.filter(master=self.monthly).values(
                        "id", "period", "original_period", "sha256"
                    )
                ),
            )
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT character_maximum_length FROM information_schema.columns WHERE table_name = 'maestras_sourcefile' AND column_name = 'period'"
                )
                self.assertEqual(cursor.fetchone()[0], 10)
        finally:
            executor = MigrationExecutor(connection)
            executor.migrate(executor.loader.graph.leaf_nodes())

    def test_batch_identical_rows_replay_and_technical_hash_survive_cell_changes(self):
        draft = self.draft()
        ids = [uuid4(), uuid4()]
        data = {
            "request_id": str(uuid4()),
            "expected_revision": 0,
            "updates": [],
            "creates": [{"id": str(pk), "values": {self.ids["DNI"]: "00001"}} for pk in ids],
        }
        result = batch_services.batch_draft(self.context, self.master.pk, draft.pk, data)
        self.assertEqual(result["validation_summary"]["error_count"], 0)
        self.assertEqual(draft.rows.count(), 2)
        self.assertEqual(
            batch_services.batch_draft(self.context, self.master.pk, draft.pk, data), result
        )
        before = dict(draft.rows.values_list("row_id", "key_hash"))
        batch_services.batch_draft(
            self.context,
            self.master.pk,
            draft.pk,
            {
                "request_id": str(uuid4()),
                "expected_revision": 1,
                "updates": [{"id": str(ids[0]), "values": {self.ids["DNI"]: "00002"}}],
                "creates": [],
            },
        )
        self.assertEqual(dict(draft.rows.values_list("row_id", "key_hash")), before)

    def test_deferred_import_validation_and_stale_commit_keep_daily_rules(self):
        source = self.register([{"Fecha": "20260428", "DNI": "00001"}] * 2, True)
        draft = self.draft(source_id=str(source.pk))
        payload = {
            "kind": "import",
            "draft_id": str(draft.pk),
            "source_id": str(source.pk),
            "expected_revision": draft.revision,
            "_master_id": str(self.master.pk),
        }
        snapshot = job_operations.snapshot(self.context, self.master.pk, payload)
        computed = job_operations.compute(payload, snapshot, None, None, lambda *_: None)
        self.assertEqual(computed["summary"]["error_count"], 0)
        self.assertEqual(computed["summary"]["warning_count"], 2)
        self.assertEqual(len({row.key_hash for row in computed["rows"]}), 2)
        with transaction.atomic():
            result = job_operations.commit(
                self.context, self.master.pk, payload, snapshot, computed
            )
        preview = ImportPreview.objects.get(pk=result["import_id"])
        validation = {
            "kind": "validate",
            "draft_id": str(draft.pk),
            "import_id": str(preview.pk),
            "expected_revision": preview.revision,
            "expected_draft_revision": draft.revision,
        }
        snapshot = job_operations.snapshot(self.context, self.master.pk, validation)
        computed = job_operations.compute(validation, snapshot, None, None, lambda *_: None)
        draft_services.change_row(
            self.context,
            self.master.pk,
            draft.pk,
            {"expected_revision": draft.revision, "values": {self.ids["DNI"]: "00999"}},
        )
        with self.assertRaises(AccessError), transaction.atomic():
            job_operations.commit(self.context, self.master.pk, validation, snapshot, computed)

    def test_comparison_independent_rows_never_merges_repeated_dni(self):
        before, after = self.draft(), self.draft(period="2026-04-29")
        for draft in (before, after):
            draft, _ = draft_services.change_row(
                self.context,
                self.master.pk,
                draft.pk,
                {"expected_revision": draft.revision, "values": {self.ids["DNI"]: "00001"}},
            )
            draft_services.validate_draft(
                self.context, self.master.pk, draft.pk, {"expected_revision": draft.revision}
            )
        before.refresh_from_db()
        after.refresh_from_db()
        options = comparison_queries.request_options(
            {
                "before_type": "draft",
                "before_id": str(before.pk),
                "before_revision": before.revision,
                "after_type": "draft",
                "after_id": str(after.pk),
                "after_revision": after.revision,
            }
        )
        compared = comparison_queries.compare(self.context, self.master.pk, options)
        self.assertEqual(
            compared["summary"], {"added": 1, "removed": 1, "modified": 0, "unchanged": 0}
        )

    def test_concurrent_daily_source_retry_creates_one_original_and_no_drafts(self):
        data = self.data()
        content = self.csv([{"Fecha": "20260428", "DNI": "00001"}])
        barrier = Barrier(2)
        original = csv_source_services.inspect_csv
        before = (SourceFile.objects.count(), Draft.objects.count(), ImportPreview.objects.count())

        def inspect(*args):
            result = original(*args)
            barrier.wait(timeout=15)
            return result

        def run():
            close_old_connections()
            try:
                return csv_source_services.register_csv(
                    self.context,
                    self.master.pk,
                    data,
                    content=content,
                    name="personal-synthetic.csv",
                )["source"].pk
            finally:
                close_old_connections()

        with (
            patch.object(csv_source_services, "inspect_csv", side_effect=inspect),
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            ids = [future.result(timeout=25) for future in (pool.submit(run), pool.submit(run))]
        self.assertEqual(ids[0], ids[1])
        self.assertEqual(
            (SourceFile.objects.count(), Draft.objects.count(), ImportPreview.objects.count()),
            (before[0] + 1, before[1], before[2]),
        )
