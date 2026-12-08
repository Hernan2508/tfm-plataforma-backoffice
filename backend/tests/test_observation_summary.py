"""Exact record unions and bounded observation groups preserve legacy validation counts."""

import json
from types import SimpleNamespace
from uuid import uuid4

from django.test import SimpleTestCase, TransactionTestCase, override_settings

from maestras import draft_services, import_services, representations
from maestras.csv_preparation_rules import rejection
from maestras.files import read_table
from maestras.models import Draft, ImportRow
from maestras.observation_summary import SUMMARY_KEY
from maestras.quality_rules import descriptor
from maestras.validation import fields_from_headers, fingerprint, key_hash
from operations import services as jobs
from tests import test_csv_preparation as fixtures


def inspect_legacy_csv(content, fields, period):
    """Reproduce retained engine-one evidence; never apply it to a new upload."""
    headers, cells = read_table(content, "csv")
    assert headers == [field["source_name"] for field in fields]
    rules = descriptor(fields, engine_version=1)
    snapshot = SimpleNamespace(engine_version=1, rules=rules, fingerprint=fingerprint(rules))
    rows = []
    for number, values in enumerate(cells, start=2):
        mapped = dict(zip([field["id"] for field in fields], values, strict=True))
        rows.append(
            ImportRow(
                source_row=number,
                row_id=uuid4(),
                values=mapped,
                original_values=mapped,
                key_hash=key_hash(fields, mapped),
            )
        )
    summary, diagnostics = import_services.diagnose_import_rows(
        fields, period, rows, quality_snapshot=snapshot
    )
    return rows, summary, diagnostics


class ObservationSummaryRulesTests(SimpleTestCase):
    def test_more_than_100_rows_and_20_duplicate_groups_are_unioned_before_examples(self):
        fields = fields_from_headers(
            uuid4(), "backs_agrupados", ["Back_Office_BA", "Periodo", "A", "B"]
        )
        values = [
            f"KEY-{index // 6},{'202608' if index < 60 else '202609'},,{'' if index < 100 else 'filled'}"
            for index in range(150)
        ] + [f"UNIQUE-{index},202609,," for index in range(50)]
        content = ("Back_Office_BA,Periodo,A,B\n" + "\n".join(values) + "\n").encode()
        rows, summary, diagnostics = inspect_legacy_csv(content, fields, "2026-09")
        self.assertEqual(summary["row_count"], 200)
        self.assertEqual(summary["error_count"], 185)
        self.assertEqual(summary["warning_count"], 350)
        self.assertGreater(len(diagnostics), 20)
        exact = summary[SUMMARY_KEY]
        self.assertEqual(exact["error_type_count"], 2)
        self.assertEqual(exact["warning_type_count"], 1)
        self.assertEqual(exact["error_record_count"], 150)
        self.assertEqual(exact["warning_record_count"], 200)
        self.assertEqual(exact["affected_record_count"], 200)
        groups = {group["code"]: group for group in exact["groups"]}
        self.assertEqual(len(groups), 3)
        self.assertEqual(
            (groups["duplicate_key"]["record_count"], groups["duplicate_key"]["occurrence_count"]),
            (150, 125),
        )
        self.assertEqual(
            (
                groups["period_mismatch"]["record_count"],
                groups["period_mismatch"]["occurrence_count"],
            ),
            (60, 60),
        )
        self.assertEqual(
            (groups["blank_value"]["record_count"], groups["blank_value"]["occurrence_count"]),
            (200, 350),
        )
        response = rejection(summary, diagnostics, rows, fields)
        self.assertEqual(response["observation_summary"], exact)
        self.assertEqual(len(response["diagnostics"]), 20)
        self.assertNotIn(SUMMARY_KEY, json.dumps(response))
        self.assertEqual(
            set(response["summary"]), {"row_count", "error_count", "warning_count", "is_valid"}
        )
        for group in exact["groups"]:
            self.assertEqual(group["row_numbers"], list(range(2, 12)))
        self.assertNotIn("KEY-", json.dumps(exact))

    def test_blank_cells_are_not_records_and_examples_remain_bounded(self):
        headers = ["Back_Office_BA", "Periodo", *[f"Empty_{index}" for index in range(30)]]
        fields = fields_from_headers(uuid4(), "backs_agrupados", headers)
        content = (
            ",".join(headers)
            + "\n"
            + "\n".join(f"PRIVATE-{index},202609" + "," * 30 for index in range(120))
            + "\n"
        ).encode()
        _, summary, _ = inspect_legacy_csv(content, fields, "2026-09")
        exact = summary[SUMMARY_KEY]
        self.assertTrue(summary["is_valid"])
        self.assertEqual(summary["warning_count"], 3600)
        self.assertEqual(exact["warning_record_count"], 120)
        self.assertEqual(exact["affected_record_count"], 120)
        self.assertEqual(exact["error_record_count"], 0)
        self.assertEqual(exact["warning_type_count"], 1)
        self.assertEqual(exact["groups"][0]["occurrence_count"], 3600)
        self.assertEqual(len(exact["groups"][0]["fields"]), 10)
        self.assertEqual(len(exact["groups"][0]["row_numbers"]), 10)
        self.assertNotIn("PRIVATE-", json.dumps(exact))
        self.assertLess(len(json.dumps(exact)), 1500)


@override_settings(ALLOWED_HOSTS=["testserver"])
class ObservationSummaryPersistenceTests(TransactionTestCase):
    setUp = fixtures.CsvPreparationTests.setUp
    data = fixtures.CsvPreparationTests.data
    post = fixtures.CsvPreparationTests.post
    snapshot = fixtures.CsvPreparationTests.snapshot

    def prepared(self):
        draft = draft_services.create_draft(self.context, self.master.pk, self.data())
        preview = import_services.create_preview(
            self.context,
            self.master.pk,
            draft.pk,
            {"expected_revision": draft.revision, "mode": "replace"},
            content=fixtures.HEADER + b"A,202609,,\nB,202609,,\n",
            file_format="csv",
        )
        return {"import": representations.preview(preview)}, preview

    def test_rejected_http_groups_do_not_create_draft_or_change_legacy_semantics(self):
        before = self.snapshot()
        values = b"".join(f"KEY-{index // 3},202608,,001\n".encode() for index in range(120))
        response = self.post(fixtures.HEADER + values)
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        self.assertEqual(body["status"], "rejected")
        self.assertEqual(body["summary"]["error_count"], 200)
        self.assertEqual(body["summary"]["warning_count"], 0)
        self.assertEqual(body["observation_summary"]["affected_record_count"], 120)
        self.assertEqual(body["observation_summary"]["error_type_count"], 2)
        self.assertEqual(len(body["observation_summary"]["groups"]), 2)
        self.assertNotIn(SUMMARY_KEY, response.content.decode())
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(Draft.objects.count(), 0)

    def test_retirement_and_deferred_revalidation_recount_actual_source_rows(self):
        body, preview = self.prepared()
        self.assertEqual(body["import"]["observation_summary"]["error_record_count"], 2)
        self.assertEqual(preview.summary[SUMMARY_KEY], body["import"]["observation_summary"])
        first = preview.rows.order_by("source_row").first()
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
        self.assertEqual(preview.summary[SUMMARY_KEY]["affected_record_count"], 1)
        job = jobs.enqueue(
            self.context,
            self.master.pk,
            {
                "kind": "validate",
                "request_id": str(uuid4()),
                "draft_id": str(preview.draft_id),
                "import_id": str(preview.pk),
                "expected_revision": preview.revision,
                "expected_draft_revision": preview.draft_revision,
            },
        )
        self.assertTrue(jobs.process_once())
        job.refresh_from_db()
        self.assertEqual(job.status, "succeeded", job.error_code)
        preview.refresh_from_db()
        exact = preview.summary[SUMMARY_KEY]
        self.assertEqual(exact["error_record_count"], 1)
        self.assertEqual(exact["groups"][0]["row_numbers"], [3])
        self.assertEqual(preview.draft.rows.count(), 0)

    def test_historical_summary_returns_explicit_unknown_without_estimation(self):
        body, preview = self.prepared()
        summary = dict(preview.summary)
        del summary[SUMMARY_KEY]
        preview.summary = summary
        preview.save(update_fields=["summary"])
        before = self.snapshot()
        response = self.client.get(
            f"/api/v1/masters/{self.master.pk}/drafts/{preview.draft_id}/imports/{preview.pk}"
        )
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json()["observation_summary"])
        self.assertEqual(response.json()["warning_count"], body["import"]["warning_count"])
        self.assertEqual(self.snapshot(), before)

    def test_staging_batch_and_draft_wire_keep_only_four_legacy_validation_fields(self):
        body, preview = self.prepared()
        row = preview.rows.order_by("source_row").first()
        field = next(
            field["id"] for field in preview.schema.fields if field["source_name"] == "Item"
        )
        root = f"/api/v1/masters/{self.master.pk}/drafts/{preview.draft_id}"
        response = self.client.post(
            root + f"/imports/{preview.pk}/rows/batch",
            {
                "request_id": str(uuid4()),
                "expected_revision": preview.revision,
                "expected_draft_revision": preview.draft_revision,
                "updates": [{"id": str(row.row_id), "values": {field: "corrected"}}],
                "creates": [],
            },
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(
            set(response.json()["validation_summary"]),
            {"row_count", "error_count", "warning_count", "is_valid"},
        )
        self.assertNotIn(SUMMARY_KEY, response.content.decode())
        current = self.client.get(root + f"/imports/{preview.pk}").json()
        self.assertEqual(current["observation_summary"]["affected_record_count"], 1)
        self.assertEqual(current["observation_summary"]["groups"][0]["row_numbers"], [3])
        draft = self.client.get(root).json()
        self.assertEqual(
            set(draft["validation_summary"]),
            {"row_count", "error_count", "warning_count", "is_valid"},
        )
        self.assertNotIn(SUMMARY_KEY, json.dumps(body))
