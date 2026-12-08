"""Backs requires its identifiers without rewriting historical rule snapshots."""

import csv
import io
import tempfile
from types import SimpleNamespace
from uuid import uuid4

from django.db import transaction
from django.test import Client, SimpleTestCase, TransactionTestCase, override_settings

from access import clock
from access.context import OperationContext
from access.errors import AccessError
from access.models import Grant, LoginSession, Master, Scope, User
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
    Maestra,
    QualityRuleSnapshot,
    ResponsibilityDesignation,
    SchemaSnapshot,
    SourceFile,
    Version,
    VersionRow,
)
from maestras.publication_services import publish_draft
from maestras.quality_rules import adopt_current, descriptor
from maestras.source_storage import read_original
from maestras.validation import diagnose, fields_from_headers, fingerprint, key_hash
from tests import test_csv_preparation as fixtures

HEADERS = ["Back_Office_BA", "Periodo", "Item", "Optional"]
CELLS = ["BACK-A", "202609", "001", ""]


def csv_content(rows):
    stream = io.StringIO(newline="")
    writer = csv.writer(stream)
    writer.writerow(HEADERS)
    writer.writerows(rows)
    return stream.getvalue().encode("utf-8")


class BacksRequiredRulesTests(SimpleTestCase):
    def setUp(self):
        self.fields = fields_from_headers(uuid4(), "backs_agrupados", HEADERS)
        self.values = dict(zip([field["id"] for field in self.fields], CELLS, strict=True))

    def test_back_and_item_require_values_but_optional_empty_values_have_no_warning(self):
        for index in (0, 2):
            field = self.fields[index]
            for empty in (None, "", " \t "):
                with self.subTest(field=field["source_name"], empty=empty):
                    summary, diagnostics = diagnose(
                        self.fields,
                        [(uuid4(), {**self.values, field["id"]: empty})],
                        period="2026-09",
                    )
                    self.assertFalse(summary["is_valid"])
                    self.assertEqual((summary["error_count"], summary["warning_count"]), (1, 0))
                    self.assertEqual(diagnostics[0]["code"], "required_field_blank")
                    self.assertEqual(diagnostics[0]["field_ids"], [field["id"]])
        for empty in (None, "", " \t "):
            summary, diagnostics = diagnose(
                self.fields,
                [(uuid4(), {**self.values, self.fields[3]["id"]: empty})],
                period="2026-09",
            )
            self.assertTrue(summary["is_valid"])
            self.assertEqual(diagnostics, [])

    def test_period_empty_wrong_or_daily_cannot_be_imported(self):
        for period in ("", " ", "202608", "20260901"):
            with self.subTest(period=period):
                cells = [*CELLS]
                cells[1] = period
                _, summary, diagnostics = inspect_csv(csv_content([cells]), self.fields, "2026-09")
                self.assertFalse(summary["is_valid"])
                self.assertEqual(summary["warning_count"], 0)
                self.assertEqual(
                    [item["code"] for item in diagnostics],
                    ["required_field_blank" if not period.strip() else "period_mismatch"],
                )

    def test_only_back_is_unique_with_existing_nfc_trim_case_sensitive_normalization(self):
        first = ["é", "202609", "001", ""]
        second = [" e\u0301 ", "202609", "002", "different"]
        _, summary, diagnostics = inspect_csv(csv_content([first, second]), self.fields, "2026-09")
        self.assertEqual((summary["error_count"], summary["warning_count"]), (1, 0))
        self.assertEqual(diagnostics[0]["code"], "duplicate_key")
        second[0], second[2] = "É", first[2]
        _, summary, diagnostics = inspect_csv(csv_content([first, second]), self.fields, "2026-09")
        self.assertTrue(summary["is_valid"])
        self.assertEqual(diagnostics, [])  # Item may repeat; Back is the only key.

    def test_engine_one_is_reproducible_and_engine_four_does_not_relabel_old_evidence(self):
        rules = descriptor(self.fields, engine_version=1)
        legacy = SimpleNamespace(engine_version=1, rules=rules, fingerprint=fingerprint(rules))
        values = {**self.values, self.fields[0]["id"]: "", self.fields[2]["id"]: ""}
        summary, diagnostics = diagnose(
            self.fields, [(uuid4(), values)], quality_snapshot=legacy, period="2026-09"
        )
        self.assertTrue(summary["is_valid"])
        self.assertEqual((summary["error_count"], summary["warning_count"]), (0, 3))
        self.assertEqual({item["code"] for item in diagnostics}, {"blank_value"})
        self.assertEqual(legacy.rules, rules)
        self.assertEqual(descriptor(self.fields)["engine_version"], 4)


@override_settings(ALLOWED_HOSTS=["testserver"])
class BacksRequiredPolicyTests(TransactionTestCase):
    data = fixtures.CsvPreparationTests.data
    post = fixtures.CsvPreparationTests.post
    snapshot = fixtures.CsvPreparationTests.snapshot

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="backs-required-synthetic-")
        self.addCleanup(self.temp.cleanup)
        setting = override_settings(MAESTRAS_PRIVATE_ROOT=self.temp.name)
        setting.enable()
        self.addCleanup(setting.disable)
        self.scope = Scope.objects.create(name="Synthetic Backs policy")
        self.user = User.objects.create_user(
            "backs-required@tfm.test", scope=self.scope, status="active"
        )
        resource = Master.objects.create(scope=self.scope, name="Synthetic Backs")
        self.master = Maestra.objects.create(
            resource=resource, scope_id=self.scope.pk, kind="backs_agrupados", responsible=self.user
        )
        ResponsibilityDesignation.objects.create(
            master=self.master,
            responsible=self.user,
            assigned_by=self.user,
            assigned_at=clock.now(),
        )
        self.context = OperationContext(self.user.pk, self.user.session_epoch, uuid4())
        for capability in ("read", "edit", "import", "publish", "export"):
            Grant.objects.create(
                user=self.user,
                scope=self.scope,
                resource=resource,
                capability="masters." + capability,
                granted_by=self.user,
            )
        self.fields = fields_from_headers(self.master.pk, self.master.kind, HEADERS)
        self.master.initial_schema = SchemaSnapshot.objects.create(
            master=self.master, fields=self.fields
        )
        self.master.save(update_fields=["initial_schema"])
        self.values = dict(zip([field["id"] for field in self.fields], CELLS, strict=True))
        self.client = Client(enforce_csrf_checks=True)
        self.client.force_login(self.user)
        LoginSession.objects.create(
            key=self.client.session.session_key, user=self.user, epoch=self.user.session_epoch
        )
        self.client.get("/api/v1/auth/csrf")
        self.url = f"/api/v1/masters/{self.master.pk}/csv-sources"

    def new_draft(self, *, legacy=False):
        draft = draft_services.create_draft(self.context, self.master.pk, self.data())
        if legacy:
            rules = descriptor(self.fields, engine_version=1)
            draft.quality_snapshot, _ = QualityRuleSnapshot.objects.get_or_create(
                master=self.master,
                fingerprint=fingerprint(rules),
                defaults={"engine_version": 1, "rules": rules},
            )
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
                "reason": "Synthetic Backs policy verification",
            },
        )

    def test_csv_rejection_creates_no_source_draft_preview_or_original_and_valid_needs_no_ack(self):
        before = self.snapshot()
        for index in (0, 1, 2):
            invalid = [*CELLS]
            invalid[index] = ""
            response = self.post(csv_content([invalid]))
            self.assertEqual(response.status_code, 200, response.content)
            self.assertEqual(response.json()["status"], "rejected")
            self.assertEqual(response.json()["summary"]["warning_count"], 0)
            self.assertEqual(self.snapshot(), before)
        response = self.post(csv_content([CELLS]))
        self.assertEqual(response.status_code, 201, response.content)
        body = response.json()
        self.assertEqual(body["status"], "registered")
        self.assertEqual((body["summary"]["error_count"], body["summary"]["warning_count"]), (0, 0))
        source = SourceFile.objects.get(pk=body["source"]["id"])
        self.assertEqual(read_original(source), csv_content([CELLS]))
        self.assertEqual(
            (Draft.objects.count(), ImportPreview.objects.count(), ImportRow.objects.count()),
            (0, 0, 0),
        )

    def test_required_summary_aggregates_cells_and_unique_rows_before_bounded_examples(self):
        cells = [[f"BACK-{index}", "202609", "", ""] for index in range(150)]
        cells[0][0] = ""
        response = self.post(csv_content(cells))
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        self.assertEqual(body["summary"]["error_count"], 151)
        self.assertEqual(body["summary"]["warning_count"], 0)
        group = body["observation_summary"]["groups"][0]
        self.assertEqual(group["code"], "required_field_blank")
        self.assertEqual((group["record_count"], group["occurrence_count"]), (150, 151))
        self.assertEqual(group["row_numbers"], list(range(2, 12)))
        self.assertEqual(set(group["fields"]), {"Back_Office_BA", "Item"})
        self.assertNotIn("BACK-", str(body))

    def test_incremental_editor_sets_period_and_blocks_publish_until_item_complete(self):
        draft = self.new_draft(legacy=True)
        old = draft.quality_snapshot
        draft, row = draft_services.change_row(
            self.context,
            self.master.pk,
            draft.pk,
            {
                "expected_revision": draft.revision,
                "values": {self.fields[0]["id"]: "BACK-A"},
            },
        )
        self.assertEqual(row.values[self.fields[1]["id"]], "202609")
        self.assertEqual(draft.quality_snapshot.engine_version, 4)
        self.assertEqual((draft.revision, draft.validation_summary["error_count"]), (1, 1))
        with self.assertRaises(AccessError):
            self.publish(draft)
        draft, row = draft_services.change_row(
            self.context,
            self.master.pk,
            draft.pk,
            {
                "expected_revision": draft.revision,
                "values": {self.fields[2]["id"]: "001"},
            },
            row_id=row.row_id,
        )
        self.assertTrue(draft.validation_summary["is_valid"])
        self.assertEqual(draft.validation_summary["warning_count"], 0)
        draft, _ = draft_services.validate_draft(
            self.context, self.master.pk, draft.pk, {"expected_revision": draft.revision}
        )
        self.assertEqual(self.publish(draft).quality_snapshot.engine_version, 4)
        old.refresh_from_db()
        self.assertEqual(old.rules, descriptor(self.fields, engine_version=1))

    def test_legacy_validated_draft_requires_revalidation_once_with_stale_cas_rejected(self):
        draft = self.new_draft(legacy=True)
        self.legacy_row(draft, {**self.values, self.fields[2]["id"]: ""})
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
        self.assertEqual(diagnostics[0]["code"], "required_field_blank")
        with self.assertRaises(AccessError):
            draft_services.validate_draft(
                self.context, self.master.pk, draft.pk, {"expected_revision": 0}
            )
        draft, _ = draft_services.validate_draft(
            self.context, self.master.pk, draft.pk, {"expected_revision": 1}
        )
        self.assertEqual(draft.revision, 1)
        self.assertFalse(draft.validation_summary["is_valid"])

    def test_batch_cannot_supply_legacy_valid_summary_for_missing_item(self):
        draft = self.new_draft(legacy=True)
        row = self.legacy_row(draft, self.values)
        before = self.snapshot()
        body = {
            "expected_revision": draft.revision,
            "request_id": str(uuid4()),
            "creates": [],
            "updates": [{"id": str(row.row_id), "values": {self.fields[2]["id"]: ""}}],
        }
        with self.assertRaises(AccessError):
            batch_services.batch_draft(self.context, self.master.pk, draft.pk, body)
        self.assertEqual(self.snapshot(), before)

    def legacy_preview(self):
        draft = self.new_draft(legacy=True)
        preview = ImportPreview.objects.create(
            draft=draft,
            schema=draft.schema,
            quality_snapshot=draft.quality_snapshot,
            draft_revision=draft.revision,
            created_by=self.user,
        )
        values = {**self.values, self.fields[2]["id"]: ""}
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

    def test_preview_upgrade_exposes_required_item_and_keeps_original_values(self):
        draft, preview = self.legacy_preview()
        original = preview.rows.get().original_values
        args = {"expected_revision": preview.revision, "expected_draft_revision": draft.revision}
        with self.assertRaises(AccessError):
            import_services.confirm_preview(
                self.context,
                self.master.pk,
                draft.pk,
                preview.pk,
                {
                    **args,
                    "confirm_replace": True,
                    "request_id": str(uuid4()),
                },
            )
        preview.refresh_from_db()
        self.assertEqual(preview.revision, 0)
        preview = import_services.validate_preview(
            self.context, self.master.pk, draft.pk, preview.pk, args
        )
        self.assertEqual(preview.quality_snapshot.engine_version, 4)
        self.assertEqual(preview.revision, 1)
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
        self.assertEqual(page["results"][0]["code"], "required_field_blank")
        self.assertEqual(preview.rows.get().original_values, original)

    def test_deferred_validation_adopts_current_rules_and_rejects_stale_commit(self):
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
        self.assertEqual(preview.quality_snapshot.engine_version, 4)
        with self.assertRaises(AccessError), transaction.atomic():
            job_operations.commit(self.context, self.master.pk, payload, snapshot, computed)

    def test_historical_version_keeps_engine_one_rows_and_summary_when_copy_uses_four(self):
        draft = self.new_draft(legacy=True)
        row = self.legacy_row(draft, {**self.values, self.fields[2]["id"]: ""})
        version = Version.objects.create(
            master=self.master,
            period=draft.period,
            schema=draft.schema,
            version_number=1,
            source_draft=draft,
            source_revision=draft.revision,
            row_count=1,
            published_by=self.user,
            reason="Synthetic historical Backs",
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
        self.assertEqual(copy.quality_snapshot.engine_version, 4)
        self.assertEqual(
            (copy.validation_summary["error_count"], copy.validation_summary["warning_count"]),
            (1, 0),
        )
        draft.quality_snapshot.refresh_from_db()
        self.assertEqual(
            before,
            (
                list(Version.objects.values()),
                list(VersionRow.objects.values()),
                dict(draft.quality_snapshot.rules),
            ),
        )

    def test_tampered_snapshot_is_not_silently_upgraded(self):
        draft = self.new_draft(legacy=True)
        draft.quality_snapshot.rules = {**draft.quality_snapshot.rules, "tampered": True}
        with self.assertRaises(AccessError):
            adopt_current(draft)
