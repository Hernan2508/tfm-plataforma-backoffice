"""Resumen personal: datos sintéticos, base PostgreSQL efímera de QA solamente."""

import json
import uuid
from datetime import timedelta
from pathlib import Path

from access import clock
from access.models import Grant
from django.test import TestCase
from maestras.models import Draft, ImportPreview, ResponsibilityDesignation, Version
from master_acceptance_fixtures import MasterAcceptanceFixtureMixin


class MasterHomeSummaryAcceptance(MasterAcceptanceFixtureMixin, TestCase):
    def setUp(self):
        super().setUp()
        self.schemas = json.loads(
            (Path(__file__).resolve().parents[2] / "contracts/access.openapi.json")
            .read_text(encoding="utf-8-sig")
        )["components"]["schemas"]
        self.summary = {
            "row_count": 7, "error_count": 0, "warning_count": 1, "is_valid": True,
        }
        ResponsibilityDesignation.objects.create(
            master=self.mu, responsible=self.reader, assigned_by=self.admin,
            assigned_at=clock.now(),
        )
        self.drafts, self.previews, self.versions = [], [], []
        now = clock.now()
        for index in range(4):
            activity = now - timedelta(minutes=4 - index)
            draft = self.make_draft(self.reader, updated_at=activity, created_at=activity)
            self.drafts.append(draft)
            self.previews.append(ImportPreview.objects.create(
                draft=draft, schema=draft.schema, created_by=self.reader,
                draft_revision=0 if index == 3 else draft.revision,
                revision=1, created_at=activity,
                summary={**self.summary, "private_extra": "NO_EXPONER_QA"},
            ))
            self.versions.append(Version.objects.create(
                master=self.mu, schema=draft.schema, source_draft=draft,
                period="2026-10", version_number=index + 1, source_revision=1,
                row_count=7, published_by=self.reader, published_at=activity,
                reason="Publicación sintética para resumen QA", request_id=uuid.uuid4(),
                request_fingerprint="0" * 64, validation_summary=self.summary,
            ))
        # A different creator on a designated master is visible once as responsible.
        self.responsible_draft = self.make_draft(self.admin, updated_at=now)
        self.closed = self.make_draft(self.reader, status="published")
        self.hidden = Draft.objects.create(
            master=self.backs, schema=self.backs.initial_schema, period="2026-10",
            created_by=self.admin, validation_summary=self.summary,
        )
        ImportPreview.objects.create(
            draft=self.closed, schema=self.closed.schema, created_by=self.reader,
            draft_revision=1, summary=self.summary,
        )
        ImportPreview.objects.create(
            draft=self.drafts[0], schema=self.drafts[0].schema, created_by=self.admin,
            draft_revision=1, summary=self.summary,
        )

    def make_draft(self, creator, **extra):
        return Draft.objects.create(
            master=self.mu, schema=self.mu.initial_schema, period="2026-10",
            created_by=creator, revision=1, validated_revision=1,
            validation_summary={**self.summary, "private_extra": "NO_EXPONER_QA"},
            **extra,
        )

    def response(self, client=None):
        response = (client or self.client_owner).get("/api/v1/masters/home-summary")
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("NO_EXPONER_QA", response.content.decode())
        return response.json()

    def test_personal_counts_limit_dedup_stale_and_closed_dtos(self):
        body = self.response()
        self.assertEqual(set(body), set(self.schemas["MasterHomeSummary"]["required"]))
        self.assertEqual(body["readable_masters_total"], 2)
        for collection, total, schema in (
            ("drafts", 5, "DraftWorkItem"),
            ("imports", 4, "ImportWorkItem"),
            ("recent_versions", 4, "VersionWorkItem"),
        ):
            self.assertEqual(body[collection]["total"], total)
            items = body[collection]["items"]
            self.assertEqual(len(items), 3)
            self.assertEqual(len({item["id"] for item in items}), 3)
            for item in items:
                self.assertEqual(set(item), set(self.schemas[schema]["required"]))
                self.assertEqual(item["master_id"], str(self.mu.pk))
                target_schema = self.schemas[schema]["properties"]["target"]["$ref"].split("/")[-1]
                self.assertEqual(set(item["target"]), set(self.schemas[target_schema]["required"]))
                if "validation_summary" in item:
                    self.assertEqual(set(item["validation_summary"]), set(self.summary))
        self.assertEqual(body["drafts"]["items"][0]["id"], str(self.responsible_draft.pk))
        self.assertEqual(body["drafts"]["items"][0]["relationship"], "responsible")
        self.assertEqual([item["id"] for item in body["imports"]["items"]],
                         [str(item.pk) for item in reversed(self.previews[1:])])
        self.assertTrue(body["imports"]["items"][0]["is_stale"])
        self.assertFalse(body["imports"]["items"][1]["is_stale"])
        self.assertEqual(self.response(), body)

    def test_no_access_returns_only_zeroes_and_empty_collections(self):
        body = self.response(self.new_client(self.outsider))
        self.assertEqual(body, {
            "readable_masters_total": 0,
            "drafts": {"total": 0, "items": []},
            "imports": {"total": 0, "items": []},
            "recent_versions": {"total": 0, "items": []},
        })

    def test_revoked_read_removes_personal_work_and_versions(self):
        self.assertEqual(self.response()["drafts"]["total"], 5)
        Grant.objects.filter(
            user=self.reader, resource=self.mu.resource,
            capability="masters.read", revoked_at__isnull=True,
        ).update(revoked_at=clock.now())
        body = self.response()
        self.assertEqual(body["readable_masters_total"], 1)
        for key in ("drafts", "imports", "recent_versions"):
            self.assertEqual(body[key], {"total": 0, "items": []})
