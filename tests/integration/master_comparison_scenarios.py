"""Comparación pública con versiones/filas exclusivamente sintéticas de QA aislado."""

import hashlib
import uuid
from urllib.parse import urlencode

from django.test import TestCase
from maestras.models import Draft, DraftRow, SchemaSnapshot, Version, VersionRow
from master_acceptance_fixtures import MasterAcceptanceFixtureMixin


class MasterComparisonAcceptance(MasterAcceptanceFixtureMixin, TestCase):
    def setUp(self):
        super().setUp()
        self.comparison_master = self.mu
        original = self.mu.initial_schema.fields
        self.key_field = next(field["id"] for field in original if field["is_key"])
        self.period_field = next(
            field["id"] for field in original if field["source_name"] == "Periodo"
        )
        self.note_field = str(uuid.uuid4())
        fields = [*original, {
            "id": self.note_field, "label": "Nota QA", "source_name": "Nota_QA",
            "type": "string", "is_key": False, "retired": False,
        }]
        schema = SchemaSnapshot.objects.create(master=self.mu, fields=fields)
        before_draft = Draft.objects.create(
            master=self.mu, period="2026-09", schema=schema, revision=3,
            validated_revision=3, validation_summary={"is_valid": True},
            created_by=self.reader,
        )
        self.before = Version.objects.create(
            master=self.mu, period="2026-09", schema=schema, version_number=1,
            source_draft=before_draft, source_revision=3, row_count=3,
            published_by=self.reader, reason="Comparación QA sintética aislada",
            request_id=uuid.uuid4(), request_fingerprint="0" * 64,
            validation_summary={"is_valid": True},
        )
        self.after = Draft.objects.create(
            master=self.mu, period="2026-10", schema=schema, revision=4,
            validated_revision=4, validation_summary={"is_valid": True},
            created_by=self.reader,
        )
        self.row_ids = {}
        for key, before, after in (
            ("sin-cambio", "igual", "igual"),
            ("modificada", "antes sintético", "después sintético"),
            ("retirada", "valor retirado", None),
            ("agregada", None, "valor nuevo"),
        ):
            key_hash = hashlib.sha256(key.encode()).hexdigest()
            self.row_ids[key] = {"hash": key_hash}
            for side, text, model, owner, period in (
                ("before", before, VersionRow, {"version": self.before}, "202609"),
                ("after", after, DraftRow, {"draft": self.after}, "202610"),
            ):
                if text is None:
                    continue
                values = {
                    field["id"]: key if field["is_key"] else ""
                    for field in original
                }
                values.update({self.note_field: text, self.period_field: period})
                row = model.objects.create(**owner, key_hash=key_hash, values=values)
                self.row_ids[key][side] = str(row.row_id)

    def comparison(self, client=None, **overrides):
        query = {
            "before_type": "version", "before_id": str(self.before.pk),
            "after_type": "draft", "after_id": str(self.after.pk),
            "after_revision": self.after.revision, "page_size": 1,
            **overrides,
        }
        return (client or self.client_owner).get(
            "/api/v1" + self.route() + "/comparison?" + urlencode(query)
        )

    def test_before_after_summary_pages_and_period_exclusion(self):
        pages = []
        for page in (1, 2, 3):
            response = self.comparison(page=page)
            self.assertEqual(response.status_code, 200)
            body = response.json()
            self.assertEqual(body["summary"], {
                "added": 1, "modified": 1, "removed": 1, "unchanged": 1,
            })
            self.assertEqual(body["count"], 3)
            self.assertIn(self.period_field, body["ignored_field_ids"])
            self.assertEqual(len(body["results"]), 1)
            self.assertEqual(bool(body["next"]), page < 3)
            self.assertEqual(bool(body["previous"]), page > 1)
            pages.extend(body["results"])
        self.assertEqual(len({row["key_hash"] for row in pages}), 3)
        modified = next(row for row in pages if row["change"] == "modified")
        self.assertEqual(modified["key_values"][self.key_field], "modificada")
        self.assertEqual(modified["before_row_id"], self.row_ids["modificada"]["before"])
        self.assertEqual(modified["after_row_id"], self.row_ids["modificada"]["after"])
        self.assertEqual(modified["changes"], [{
            "field_id": self.note_field, "before": "antes sintético",
            "after": "después sintético",
        }])
        for change in ("added", "modified", "removed"):
            response = self.comparison(change=change)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["count"], 1)
            self.assertEqual(response.json()["results"][0]["change"], change)

    def test_other_scope_cannot_discover_comparison(self):
        response = self.comparison(client=self.new_client(self.outsider))
        self.assertEqual(response.status_code, 404)

    def test_stale_revision_and_incompatible_schema_are_conflicts(self):
        self.assertEqual(self.comparison(after_revision=3).status_code, 409)
        changed = [dict(field) for field in self.after.schema.fields]
        changed[-1]["type"] = "incompatible-qa"
        self.after.schema = SchemaSnapshot.objects.create(master=self.mu, fields=changed)
        self.after.save(update_fields=["schema"])
        self.assertEqual(self.comparison().status_code, 409)
