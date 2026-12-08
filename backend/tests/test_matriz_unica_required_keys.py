"""Current MU rules require the complete combined key without rewriting historical evidence."""

import io
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

from django.db import transaction
from django.test import SimpleTestCase, TransactionTestCase, override_settings
from openpyxl import load_workbook

from access.errors import AccessError
from maestras import (
    batch_services,
    draft_services,
    import_diagnostics,
    import_services,
    job_operations,
)
from maestras.csv_preparation_rules import inspect_csv
from maestras.models import (
    Draft,
    DraftRow,
    ImportPreview,
    ImportRow,
    QualityRuleSnapshot,
    SchemaSnapshot,
    Version,
    VersionRow,
)
from maestras.observation_summary import SUMMARY_KEY, WHITESPACE_KEY, present_observation_summary
from maestras.publication_services import publish_draft
from maestras.quality_rules import adopt_current, descriptor, require_supported
from maestras.source_services import register_source
from maestras.validation import KEY_NAMES, diagnose, fields_from_headers, fingerprint, key_hash
from tests import test_csv_preparation as fixtures

HEADERS = [*KEY_NAMES["matriz_unica"], "Periodo", "ID_Tematico", "Extra"]
CELLS = ["Q", "M", "SM", "SN", "E", "202609", "", ""]


def csv_content(cells):
    return (",".join(HEADERS) + "\n" + "\n".join(",".join(row) for row in cells) + "\n").encode()


class MatrizUnicaRulesTests(SimpleTestCase):
    def setUp(self):
        self.fields = fields_from_headers(uuid4(), "matriz_unica", HEADERS)

    def test_each_required_key_rejects_none_empty_and_whitespace_but_optional_blanks_do_not_warn(
        self,
    ):
        values = dict(zip([f["id"] for f in self.fields], CELLS, strict=True))
        for field in self.fields[:5]:
            for empty in (None, "", " \t "):
                with self.subTest(field=field["source_name"], empty=empty):
                    summary, diagnostics = diagnose(
                        self.fields, [(uuid4(), {**values, field["id"]: empty})]
                    )
                    self.assertFalse(summary["is_valid"])
                    self.assertEqual(summary["error_count"], 1)
                    self.assertEqual(summary["warning_count"], 0)
                    self.assertEqual(diagnostics[0]["code"], "required_key_blank")
        summary, diagnostics = diagnose(self.fields, [(uuid4(), values)])
        self.assertTrue(summary["is_valid"])
        self.assertEqual(diagnostics, [])

    def test_unique_combination_preserves_nfc_trim_case_sensitive_and_period(self):
        second = [*CELLS]
        second[4] = "other"
        _, summary, _ = inspect_csv(csv_content([CELLS, second]), self.fields, "2026-09")
        self.assertTrue(summary["is_valid"])
        composed, decomposed = [*CELLS], [*CELLS]
        composed[0], decomposed[0] = "é", " e\u0301 "
        _, summary, diagnostics = inspect_csv(
            csv_content([composed, decomposed]), self.fields, "2026-09"
        )
        self.assertEqual(summary["error_count"], 1)
        self.assertEqual(diagnostics[0]["code"], "duplicate_key")
        decomposed[0] = "É"
        _, summary, _ = inspect_csv(csv_content([composed, decomposed]), self.fields, "2026-09")
        self.assertTrue(summary["is_valid"])
        second[5] = ""
        _, summary, diagnostics = inspect_csv(csv_content([second]), self.fields, "2026-09")
        self.assertEqual([d["code"] for d in diagnostics], ["period_mismatch"])
        self.assertEqual(summary["warning_count"], 0)

    def test_legacy_mu_and_backs_rules_remain_reproducible_without_new_claims(self):
        rules = descriptor(self.fields, engine_version=1)
        legacy = SimpleNamespace(engine_version=1, rules=rules, fingerprint=fingerprint(rules))
        values = dict(zip([f["id"] for f in self.fields], CELLS, strict=True))
        summary, diagnostics = diagnose(self.fields, [(uuid4(), values)], quality_snapshot=legacy)
        self.assertEqual(summary["warning_count"], 2)
        self.assertEqual({d["code"] for d in diagnostics}, {"blank_value"})
        backs = fields_from_headers(
            uuid4(), "backs_agrupados", ["Back_Office_BA", "Periodo", "Extra"]
        )
        rules = descriptor(backs, engine_version=1)
        legacy = SimpleNamespace(engine_version=1, rules=rules, fingerprint=fingerprint(rules))
        summary, _ = diagnose(
            backs,
            [(uuid4(), {backs[0]["id"]: "", backs[1]["id"]: "202609", backs[2]["id"]: ""})],
            quality_snapshot=legacy,
        )
        self.assertEqual(summary["warning_count"], 2)
        self.assertEqual(summary["error_count"], 0)

    def test_whitespace_information_is_bounded_and_never_changes_validation_or_raw_values(self):
        cells = [[f" PRIVATE-{index} ", "\tM\t", *CELLS[2:]] for index in range(150)]
        content = csv_content(cells)
        rows, summary, diagnostics = inspect_csv(content, self.fields, "2026-09")
        self.assertEqual((summary["error_count"], summary["warning_count"]), (0, 0))
        self.assertTrue(summary["is_valid"])
        self.assertEqual(diagnostics, [])
        self.assertEqual(summary[SUMMARY_KEY]["groups"], [])
        information = summary[WHITESPACE_KEY]
        self.assertNotIn("key_whitespace", summary[SUMMARY_KEY])
        self.assertEqual(present_observation_summary(summary)["key_whitespace"], information)
        self.assertNotIn("key_whitespace", summary[SUMMARY_KEY])
        self.assertEqual(
            information,
            {
                "record_count": 150,
                "cell_count": 300,
                "row_numbers": list(range(2, 12)),
                "fields": ["Motivo", "Quiebre"],
            },
        )
        self.assertNotIn("PRIVATE-", str(information))
        self.assertEqual(rows[0].values[self.fields[0]["id"]], " PRIVATE-0 ")
        self.assertEqual(rows[0].original_values, rows[0].values)
        self.assertEqual(content, csv_content(cells))
        backs = fields_from_headers(
            uuid4(), "backs_agrupados", ["Back_Office_BA", "Periodo", "Extra", "Item"]
        )
        _, summary, _ = inspect_csv(
            b"Back_Office_BA,Periodo,Extra,Item\n BACK ,202609,,001\n", backs, "2026-09"
        )
        self.assertNotIn("key_whitespace", summary[SUMMARY_KEY])


@override_settings(ALLOWED_HOSTS=["testserver"])
class MatrizUnicaPolicyTests(TransactionTestCase):
    data = fixtures.CsvPreparationTests.data
    post = fixtures.CsvPreparationTests.post
    snapshot = fixtures.CsvPreparationTests.snapshot

    def setUp(self):
        fixtures.CsvPreparationTests.setUp(self)
        self.master.kind = "matriz_unica"
        self.fields = fields_from_headers(self.master.pk, "matriz_unica", HEADERS)
        self.master.initial_schema = SchemaSnapshot.objects.create(
            master=self.master, fields=self.fields
        )
        self.master.save(update_fields=["kind", "initial_schema"])
        self.values = dict(zip([f["id"] for f in self.fields], CELLS, strict=True))

    def new_draft(self, *, legacy=False):
        draft = draft_services.create_draft(self.context, self.master.pk, self.data())
        if legacy:
            rules = descriptor(self.fields, engine_version=1)
            snapshot, _ = QualityRuleSnapshot.objects.get_or_create(
                master=self.master,
                fingerprint=fingerprint(rules),
                defaults={"engine_version": 1, "rules": rules},
            )
            draft.quality_snapshot = snapshot
            draft.save(update_fields=["quality_snapshot"])
        return draft

    def legacy_row(self, draft, values):
        row = DraftRow.objects.create(
            draft=draft, values=values, key_hash=key_hash(self.fields, values)
        )
        draft_services.refresh_validation(draft)
        draft.validated_revision = draft.revision
        draft.save(update_fields=["validation_summary", "validated_revision"])
        return row

    def publish(self, draft):
        return publish_draft(
            self.context,
            self.master.pk,
            draft.pk,
            {
                "expected_revision": draft.revision,
                "period": draft.period,
                "request_id": str(uuid4()),
                "reason": "Synthetic policy verification",
            },
        )

    def test_csv_blank_required_rejected_without_work_optional_blank_ready_without_ack(self):
        before = self.snapshot()
        invalid = [*CELLS]
        invalid[0], invalid[1] = "", " "
        response = self.post(csv_content([invalid]))
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        self.assertEqual(body["status"], "rejected")
        group = body["observation_summary"]["groups"][0]
        self.assertEqual(
            (group["code"], group["record_count"], group["occurrence_count"]),
            ("required_key_blank", 1, 2),
        )
        self.assertEqual(self.snapshot(), before)
        response = self.post(csv_content([CELLS]))
        self.assertEqual(response.status_code, 201, response.content)
        body = response.json()
        self.assertEqual(body["import"]["warning_count"], 0)
        self.assertEqual(body["import"]["observation_summary"]["groups"], [])
        self.assertEqual(
            Draft.objects.get(pk=body["draft"]["id"]).quality_snapshot.engine_version, 2
        )

    def test_incremental_editor_upgrade_records_errors_then_allows_complete_combined_key(self):
        draft = self.new_draft(legacy=True)
        old = draft.quality_snapshot
        draft, row = draft_services.change_row(
            self.context,
            self.master.pk,
            draft.pk,
            {
                "expected_revision": draft.revision,
                "values": {self.fields[0]["id"]: "Q"},
            },
        )
        self.assertEqual((draft.revision, draft.validation_summary["error_count"]), (1, 4))
        self.assertEqual(draft.quality_snapshot.engine_version, 2)
        for field in self.fields[1:5]:
            draft, row = draft_services.change_row(
                self.context,
                self.master.pk,
                draft.pk,
                {
                    "expected_revision": draft.revision,
                    "values": {field["id"]: self.values[field["id"]]},
                },
                row_id=row.row_id,
            )
        self.assertEqual(draft.validation_summary["warning_count"], 0)
        self.assertTrue(draft.validation_summary["is_valid"])
        old.refresh_from_db()
        self.assertEqual(old.rules, descriptor(self.fields, engine_version=1))
        draft, _ = draft_services.validate_draft(
            self.context, self.master.pk, draft.pk, {"expected_revision": draft.revision}
        )
        version = self.publish(draft)
        self.assertEqual(version.quality_snapshot.engine_version, 2)

    def test_legacy_validated_draft_cannot_publish_and_validate_promotes_once_with_cas(self):
        draft = self.new_draft(legacy=True)
        values = {**self.values, self.fields[0]["id"]: ""}
        self.legacy_row(draft, values)
        self.assertTrue(draft.validation_summary["is_valid"])
        before = self.snapshot()
        with self.assertRaises(AccessError) as failure:
            self.publish(draft)
        self.assertEqual(failure.exception.code, "conflict")
        self.assertEqual(self.snapshot(), before)
        draft, diagnostics = draft_services.validate_draft(
            self.context, self.master.pk, draft.pk, {"expected_revision": 0}
        )
        self.assertEqual(draft.revision, 1)
        self.assertFalse(draft.validation_summary["is_valid"])
        self.assertEqual(diagnostics[0]["code"], "required_key_blank")
        with self.assertRaises(AccessError):
            draft_services.validate_draft(
                self.context, self.master.pk, draft.pk, {"expected_revision": 0}
            )
        draft, _ = draft_services.validate_draft(
            self.context, self.master.pk, draft.pk, {"expected_revision": 1}
        )
        self.assertEqual(draft.revision, 1)
        with self.assertRaises(AccessError):
            self.publish(draft)

    def test_batch_checks_current_policy_before_supplied_summary_and_rolls_back_invalid(self):
        draft = self.new_draft(legacy=True)
        row = self.legacy_row(draft, self.values)
        before = self.snapshot()
        data = {
            "expected_revision": draft.revision,
            "request_id": str(uuid4()),
            "creates": [],
            "updates": [{"id": str(row.row_id), "values": {self.fields[0]["id"]: ""}}],
        }
        with self.assertRaises(AccessError):
            batch_services.batch_draft(self.context, self.master.pk, draft.pk, data)
        self.assertEqual(self.snapshot(), before)
        data["updates"][0]["values"] = {self.fields[0]["id"]: "NEW"}
        batch_services.batch_draft(self.context, self.master.pk, draft.pk, data)
        draft.refresh_from_db()
        self.assertEqual(draft.quality_snapshot.engine_version, 2)
        self.assertEqual(draft.validation_summary["warning_count"], 0)

    def legacy_preview(self):
        draft = self.new_draft(legacy=True)
        preview = ImportPreview.objects.create(
            draft=draft,
            schema=draft.schema,
            quality_snapshot=draft.quality_snapshot,
            draft_revision=draft.revision,
            created_by=self.user,
        )
        values = {**self.values, self.fields[0]["id"]: ""}
        row = ImportRow.objects.create(
            preview=preview,
            source_row=2,
            values=values,
            original_values=values,
            key_hash=key_hash(self.fields, values),
        )
        preview.summary, preview.diagnostics = import_services.diagnose_import_rows(
            self.fields, draft.period, [row], quality_snapshot=draft.quality_snapshot
        )
        row.save(update_fields=["diagnostics"])
        preview.save(update_fields=["summary", "diagnostics"])
        return draft, preview

    def test_preview_revalidation_upgrades_cas_and_detail_report_exposes_required_key(self):
        draft, preview = self.legacy_preview()
        args = {"expected_revision": preview.revision, "expected_draft_revision": draft.revision}
        with self.assertRaises(AccessError):
            import_services.confirm_preview(
                self.context,
                self.master.pk,
                draft.pk,
                preview.pk,
                {**args, "confirm_replace": True, "request_id": str(uuid4())},
            )
        preview.refresh_from_db()
        self.assertEqual(preview.revision, args["expected_revision"])
        preview = import_services.validate_preview(
            self.context, self.master.pk, draft.pk, preview.pk, args
        )
        self.assertEqual(preview.revision, args["expected_revision"] + 1)
        self.assertEqual(preview.summary[SUMMARY_KEY]["groups"][0]["code"], "required_key_blank")
        page = import_diagnostics.page(
            self.context,
            self.master.pk,
            draft.pk,
            preview.pk,
            preview.revision,
            draft.revision,
            1,
            "error",
        )
        self.assertEqual(page["count"], 1)
        self.assertEqual(page["results"][0]["code"], "required_key_blank")
        records = list(import_diagnostics.rows_snapshot(preview))
        report = import_diagnostics.report(self.fields, records, lambda *_: None)
        workbook = load_workbook(io.BytesIO(report["content"]), read_only=True)
        try:
            self.assertIn("required_key_blank", str(list(workbook.active.values)))
        finally:
            workbook.close()
        with self.assertRaises(AccessError):
            import_services.validate_preview(
                self.context, self.master.pk, draft.pk, preview.pk, args
            )

    def test_deferred_validation_uses_new_policy_and_rejects_stale_commit(self):
        draft, preview = self.legacy_preview()
        payload = {
            "kind": "validate",
            "draft_id": str(draft.pk),
            "import_id": str(preview.pk),
            "expected_revision": preview.revision,
            "expected_draft_revision": draft.revision,
        }
        snapshot = job_operations.snapshot(self.context, self.master.pk, payload)
        computed = job_operations.compute(payload, snapshot, None, None, lambda *_: None)
        self.assertFalse(computed["summary"]["is_valid"])
        with transaction.atomic():
            job_operations.commit(self.context, self.master.pk, payload, snapshot, computed)
        preview.refresh_from_db()
        self.assertEqual(preview.quality_snapshot.engine_version, 2)
        with self.assertRaises(AccessError), transaction.atomic():
            job_operations.commit(self.context, self.master.pk, payload, snapshot, computed)
        payload["expected_revision"] = preview.revision
        snapshot = job_operations.snapshot(self.context, self.master.pk, payload)
        computed = job_operations.compute(payload, snapshot, None, None, lambda *_: None)
        draft_services.change_row(
            self.context,
            self.master.pk,
            draft.pk,
            {"expected_revision": draft.revision, "values": self.values},
        )
        with self.assertRaises(AccessError), transaction.atomic():
            job_operations.commit(self.context, self.master.pk, payload, snapshot, computed)

    def test_unsupported_snapshot_is_not_silently_adopted(self):
        draft = self.new_draft(legacy=True)
        draft.quality_snapshot.rules = {**draft.quality_snapshot.rules, "unexpected": True}
        with self.assertRaises(AccessError):
            adopt_current(draft)
        with self.assertRaises(AccessError):
            require_supported(
                SimpleNamespace(engine_version=3, rules={}, fingerprint=""), self.fields
            )

    def test_historical_version_and_snapshot_unchanged_while_new_copy_uses_current_policy(self):
        draft = self.new_draft(legacy=True)
        row = self.legacy_row(draft, self.values)
        version = Version.objects.create(
            master=self.master,
            period=draft.period,
            schema=draft.schema,
            version_number=1,
            source_draft=draft,
            source_revision=draft.revision,
            row_count=1,
            published_by=self.user,
            reason="Synthetic retained version",
            request_id=uuid4(),
            request_fingerprint="0" * 64,
            validation_summary=draft.validation_summary,
            quality_snapshot=draft.quality_snapshot,
        )
        VersionRow.objects.create(
            version=version, row_id=row.row_id, values=row.values, key_hash=row.key_hash
        )
        draft.status = "published"
        draft.save(update_fields=["status"])
        before = (
            list(Version.objects.values()),
            list(VersionRow.objects.values()),
            dict(draft.quality_snapshot.rules),
        )
        response = self.client.get(f"/api/v1/masters/{self.master.pk}/versions/{version.pk}")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["validation_summary"]["warning_count"], 2)
        self.master.refresh_from_db()
        copy = draft_services.create_draft(
            self.context,
            self.master.pk,
            {
                "expected_revision": self.master.revision,
                "period": "2026-10",
                "base_version_id": str(version.pk),
            },
        )
        self.assertEqual(copy.quality_snapshot.engine_version, 2)
        self.assertEqual(copy.validation_summary["warning_count"], 0)
        draft.quality_snapshot.refresh_from_db()
        self.assertEqual(
            before,
            (
                list(Version.objects.values()),
                list(VersionRow.objects.values()),
                dict(draft.quality_snapshot.rules),
            ),
        )

    def test_source_and_sync_import_evaluate_current_mu_rules_without_rewriting_original(self):
        invalid = [*CELLS]
        invalid[0] = ""
        content = csv_content([invalid])
        path = Path(self.temp.name) / "synthetic-mu.csv"
        path.write_bytes(content)
        source = register_source(self.master.pk, path, "2026-09", actor_id=self.user.pk)
        self.assertEqual(source.status, "blocked")
        self.assertEqual(source.diagnostics[0]["code"], "required_key_blank")
        self.assertEqual(path.read_bytes(), content)
        draft = self.new_draft(legacy=True)
        preview = import_services.create_preview(
            self.context,
            self.master.pk,
            draft.pk,
            {
                "expected_revision": draft.revision,
                "mode": "replace",
            },
            content=content,
            file_format="csv",
        )
        self.assertEqual(preview.quality_snapshot.engine_version, 2)
        self.assertEqual(preview.summary["warning_count"], 0)
        self.assertFalse(preview.summary["is_valid"])

    def test_csv_whitespace_metadata_preserves_duplicate_counts_and_original_values_through_confirm(
        self,
    ):
        padded = [*CELLS]
        padded[0], padded[1] = " Q ", "\u00a0M\u00a0"
        before = self.snapshot()
        response = self.post(csv_content([padded, CELLS]))
        self.assertEqual(response.status_code, 200, response.content)
        rejected = response.json()
        self.assertEqual(rejected["summary"]["error_count"], 1)
        self.assertEqual(rejected["summary"]["warning_count"], 0)
        self.assertEqual(rejected["observation_summary"]["affected_record_count"], 2)
        self.assertEqual(rejected["observation_summary"]["key_whitespace"]["record_count"], 1)
        self.assertEqual(rejected["observation_summary"]["key_whitespace"]["cell_count"], 2)
        self.assertEqual(self.snapshot(), before)
        response = self.post(csv_content([padded]))
        self.assertEqual(response.status_code, 201, response.content)
        body = response.json()
        preview = ImportPreview.objects.get(pk=body["import"]["id"])
        self.assertNotIn("key_whitespace", preview.summary[SUMMARY_KEY])
        self.assertEqual(
            body["import"]["observation_summary"]["key_whitespace"], preview.summary[WHITESPACE_KEY]
        )
        original = dict(zip([field["id"] for field in self.fields], padded, strict=True))
        self.assertEqual(preview.rows.get().original_values, original)
        self.assertEqual((body["import"]["error_count"], body["import"]["warning_count"]), (0, 0))
        self.assertTrue(body["import"]["can_confirm"])
        _, draft = import_services.confirm_preview(
            self.context,
            self.master.pk,
            preview.draft_id,
            preview.pk,
            {
                "expected_revision": preview.revision,
                "expected_draft_revision": preview.draft_revision,
                "confirm_replace": True,
                "request_id": str(uuid4()),
            },
        )
        self.assertEqual(draft.rows.get().values, original)
        self.assertEqual(preview.rows.get().original_values, original)
        self.assertEqual(draft.validation_summary["warning_count"], 0)

    def test_whitespace_information_updates_on_revalidation_and_retirement_without_backfilling_reads(
        self,
    ):
        padded, plain = [*CELLS], [*CELLS]
        padded[0], plain[0] = " A ", "B"
        response = self.post(csv_content([padded, plain]))
        self.assertEqual(response.status_code, 201, response.content)
        preview = ImportPreview.objects.get(pk=response.json()["import"]["id"])
        first = preview.rows.get(source_row=2)
        del preview.summary[WHITESPACE_KEY]
        preview.save(update_fields=["summary"])
        before = self.snapshot()
        result = self.client.get(
            f"/api/v1/masters/{self.master.pk}/drafts/{preview.draft_id}/imports/{preview.pk}"
        )
        self.assertEqual(result.status_code, 200)
        self.assertNotIn("key_whitespace", result.json()["observation_summary"])
        self.assertEqual(self.snapshot(), before)
        preview = import_services.validate_preview(
            self.context,
            self.master.pk,
            preview.draft_id,
            preview.pk,
            {
                "expected_revision": preview.revision,
                "expected_draft_revision": preview.draft_revision,
            },
        )
        self.assertEqual(preview.summary[WHITESPACE_KEY]["row_numbers"], [2])
        preview, _ = import_services.change_import_row(
            self.context,
            self.master.pk,
            preview.draft_id,
            preview.pk,
            first.row_id,
            {
                "expected_revision": preview.revision,
                "expected_draft_revision": preview.draft_revision,
            },
            retire=True,
        )
        self.assertNotIn(WHITESPACE_KEY, preview.summary)
        self.assertEqual((preview.summary["error_count"], preview.summary["warning_count"]), (0, 0))
        first.refresh_from_db()
        self.assertEqual(first.original_values[self.fields[0]["id"]], " A ")
