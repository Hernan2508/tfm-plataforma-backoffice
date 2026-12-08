"""Synthetic end-to-end workload classification, provenance and download boundaries."""

import csv
import hashlib
import io
import tempfile
import zipfile
from unittest.mock import patch
from uuid import uuid4

from django.test import Client, SimpleTestCase, TransactionTestCase, override_settings
from django.utils import timezone
from jsonschema import Draft202012Validator

from access.context import OperationContext
from access.contracts import contract
from access.errors import AccessError
from access.models import AuditEvent, Grant, LoginSession, Master, Scope, User
from maestras.models import Draft, Maestra, SchemaSnapshot, SourceFile, Version, VersionRow
from maestras.source_storage import store_original
from maestras.validation import fields_from_headers
from tests.test_pretemporal import zipped
from workloads import batch_services, services
from workloads.classification import back_lookup, classify
from workloads.export_files import download
from workloads.models import WorkloadBatch


@override_settings(ALLOWED_HOSTS=["testserver"])
class WorkloadBatchTests(TransactionTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="synthetic-workloads-")
        self.addCleanup(self.temp.cleanup)
        settings = override_settings(MAESTRAS_PRIVATE_ROOT=self.temp.name)
        settings.enable()
        self.addCleanup(settings.disable)
        self.scope = Scope.objects.create(name="Synthetic workload area")
        self.user = User.objects.create_user(
            "workloads@tfm.test", scope=self.scope, status="active"
        )
        self.context = OperationContext(self.user.pk, self.user.session_epoch, uuid4())
        resource = Master.objects.create(scope=self.scope, name="Synthetic Backs")
        self.master = Maestra.objects.create(
            resource=resource, scope_id=self.scope.pk, kind="backs_agrupados"
        )
        for capability in ("masters.read", "masters.export"):
            Grant.objects.create(
                user=self.user,
                scope=self.scope,
                resource=resource,
                capability=capability,
                granted_by=self.user,
            )
        self.headers = ["Periodo", "Item", "Back_Office_BA", "Gestiona_Com_BA_Final", "Optional"]
        self.schema = SchemaSnapshot.objects.create(
            master=self.master,
            fields=fields_from_headers(resource.pk, "backs_agrupados", self.headers),
        )
        self.source("2026-09", [["202609", "1", "BACK-A", "OTHER", ""]])
        self.current = self.source(
            "2026-10",
            [
                ["202610", "1", "BACK-A", "COM", ""],
                ["202610", "2", " BACK-A ", "COM", ""],
                ["202610", "3", "BACK-B", "OTHER", ""],
                ["202610", "4", "BACK-C", "COM", ""],
                ["202610", "5", "BACK-C", "OTHER", ""],
            ],
        )
        payload = zipped(
            "Ticket,estado,requerimiento,Quiebre,ClienteNombre,Extra\n"
            "SYN-1,Recepcionado,REQ-1,BACK-A,Synthetic,\n"
            "SYN-1,Recepcionado,REQ-2, BACK-A ,=1+1,exact\n"
            "SYN-2,PENDIENTE,REQ-3,BACK-A,Synthetic,\n"
            "SYN-3,Recepcionado,REQ-4,BACK-B,Synthetic,\n"
            "SYN-4,Recepcionado,REQ-5,BACK-X,Synthetic,\n"
            "SYN-5,Recepcionado,REQ-6,BACK-C,Synthetic,\n"
        )
        self.load_id = services.register(self.context, "synthetic.zip", payload)["batch"]["id"]

    def source(self, period, rows):
        buffer = io.StringIO(newline="")
        writer = csv.writer(buffer)
        writer.writerow(self.headers)
        writer.writerows(rows)
        payload = buffer.getvalue().encode()
        path, digest = store_original(payload, "csv")
        return SourceFile.objects.create(
            master=self.master,
            schema=self.schema,
            period=period,
            name=f"Backs_{period}.csv",
            format="csv",
            sha256=digest,
            original_path=path,
            row_count=len(rows),
        )

    def classify(self):
        return batch_services.classification(self.context, self.load_id)

    def generate(self):
        return batch_services.create(
            self.context, {"load_id": self.load_id, "source": self.classify()["source"]}
        )

    def test_classification_reconciles_and_duplicate_match_does_not_multiply_original_rows(self):
        result = self.classify()
        self.assertIsNone(result["reason"])
        self.assertEqual(result["source"]["id"], str(self.current.pk))
        self.assertEqual(result["counts"], {"com": 3, "non_com": 1, "unmatched": 1, "ambiguous": 1})
        self.assertEqual(
            result["received_counts"], {"com": 2, "non_com": 1, "unmatched": 1, "ambiguous": 1}
        )
        self.assertEqual(result["eligible_count"], 2)
        self.assertTrue(result["can_generate"])
        schema = {
            **contract()["components"]["schemas"]["WorkloadClassification"],
            "components": contract()["components"],
        }
        Draft202012Validator(schema).validate(result)

    def test_latest_period_ignores_future_and_drafts_and_prefers_published_same_period(self):
        self.source("2099-01", [["209901", "1", "BACK-B", "COM", ""]])
        draft = Draft.objects.create(
            master=self.master, period="2026-11", schema=self.schema, created_by=self.user
        )
        self.assertEqual(self.classify()["source"]["id"], str(self.current.pk))
        version = Version.objects.create(
            master=self.master,
            period="2026-10",
            schema=self.schema,
            source_draft=draft,
            source_revision=0,
            version_number=1,
            row_count=1,
            published_by=self.user,
            reason="Synthetic test",
            request_id=uuid4(),
            request_fingerprint="a" * 64,
        )
        VersionRow.objects.create(
            version=version,
            key_hash="b" * 64,
            values={
                field["id"]: value
                for field, value in zip(
                    self.schema.fields, ["202610", "1", "BACK-B", "COM", ""], strict=True
                )
            },
        )
        result = self.classify()
        self.assertEqual(result["source"]["kind"], "version")
        self.assertEqual(result["source"]["id"], str(version.pk))
        self.assertEqual(result["eligible_count"], 1)
        version.archived_at = timezone.now()
        version.save(update_fields=["archived_at"])
        self.assertEqual(self.classify()["source"]["id"], str(self.current.pk))

    def test_creation_retry_snapshots_and_csv_zip_preserve_fields_order_rows_without_formula_execution(
        self,
    ):
        result = self.generate()
        batch = result["batch"]
        self.assertFalse(result["reused"])
        self.assertEqual(batch["record_count"], 2)
        self.assertEqual(len(batch["groups"]), 1)
        original = list(WorkloadBatch.objects.get().load.rows.values_list("values", flat=True))
        csv_bytes, filename, _ = download(self.context, batch["id"], batch["groups"][0]["id"])
        rows = list(csv.reader(io.StringIO(csv_bytes.decode("utf-8-sig"))))
        self.assertEqual(
            rows[0], ["Ticket", "estado", "requerimiento", "Quiebre", "ClienteNombre", "Extra"]
        )
        self.assertEqual(len(rows), 3)
        self.assertEqual(rows[1][0], rows[2][0])
        self.assertEqual(rows[2][3:], [" BACK-A ", "'=1+1", "exact"])
        zip_bytes, _, mime = download(self.context, batch["id"])
        self.assertEqual(mime, "application/zip")
        with zipfile.ZipFile(io.BytesIO(zip_bytes)) as archive:
            self.assertEqual(archive.namelist(), [filename])
            self.assertEqual(archive.read(filename), csv_bytes)
        self.assertEqual(
            original, list(WorkloadBatch.objects.get().load.rows.values_list("values", flat=True))
        )
        new_source = self.source("2026-11", [["202611", "1", "BACK-A", "OTHER", ""]])
        self.assertEqual(self.classify()["source"]["id"], str(new_source.pk))
        self.assertEqual(
            batch_services.describe(self.context, batch_services.record(self.context, batch["id"]))[
                "source"
            ],
            batch["source"],
        )
        retry = batch_services.create(
            self.context, {"load_id": self.load_id, "source": batch["source"]}
        )
        self.assertTrue(retry["reused"])
        self.assertEqual(WorkloadBatch.objects.count(), 1)
        self.assertEqual(AuditEvent.objects.filter(action="workloads.generate").count(), 1)
        self.assertNotIn(
            "Synthetic",
            str(
                list(
                    AuditEvent.objects.filter(action__startswith="workloads.").values_list(
                        "details", flat=True
                    )
                )
            ),
        )

    def test_stale_snapshot_empty_eligible_and_missing_column_create_nothing(self):
        source = self.classify()["source"]
        self.source("2026-11", [["202611", "1", "BACK-A", "OTHER", ""]])
        with self.assertRaises(AccessError) as stale:
            batch_services.create(self.context, {"load_id": self.load_id, "source": source})
        self.assertEqual(stale.exception.status, 409)
        with self.assertRaises(AccessError):
            self.generate()
        other = services.register(self.context, "missing.zip", zipped())["batch"]["id"]
        missing = batch_services.classification(self.context, other)
        self.assertIn("Quiebre", missing["reason"])
        self.assertFalse(missing["can_generate"])
        self.assertEqual(WorkloadBatch.objects.count(), 0)

    def test_owner_read_export_and_archive_boundaries(self):
        batch = self.generate()["batch"]
        stranger = User.objects.create_user("stranger@tfm.test", scope=self.scope, status="active")
        context = OperationContext(stranger.pk, stranger.session_epoch, uuid4())
        for action in (
            lambda: batch_services.classification(context, self.load_id),
            lambda: batch_services.record(context, batch["id"]),
            lambda: download(context, batch["id"]),
        ):
            with self.assertRaises(AccessError) as error:
                action()
            self.assertEqual(error.exception.status, 404)
        Grant.objects.filter(user=self.user, capability="masters.export").delete()
        self.assertFalse(self.classify()["can_generate"])
        self.assertFalse(
            batch_services.describe(self.context, batch_services.record(self.context, batch["id"]))[
                "download_allowed"
            ]
        )
        with self.assertRaises(AccessError):
            download(self.context, batch["id"])
        Grant.objects.filter(user=self.user, capability="masters.read").delete()
        self.assertEqual(batch_services.listing(self.context, 1)["count"], 0)
        with self.assertRaises(AccessError):
            batch_services.record(self.context, batch["id"])

    def test_api_csrf_typed_routes_and_unknown_group(self):
        client = Client(enforce_csrf_checks=True)
        client.force_login(self.user)
        LoginSession.objects.create(
            key=client.session.session_key, user=self.user, epoch=self.user.session_epoch
        )
        client.get("/api/v1/auth/csrf")
        url = "/api/v1/workloads/batches"
        data = {"load_id": self.load_id, "source": self.classify()["source"]}
        self.assertEqual(client.post(url, data, content_type="application/json").status_code, 403)
        response = client.post(
            url,
            data,
            content_type="application/json",
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 201, response.content)
        batch = response.json()["batch"]
        self.assertEqual(client.get(f"{url}/{batch['id']}").status_code, 200)
        self.assertEqual(
            client.get(
                f"{url}/{batch['id']}/download?group={hashlib.sha256(b'unknown').hexdigest()}"
            ).status_code,
            404,
        )
        self.assertEqual(
            client.get(f"{url}/{batch['id']}/download?group=../secret").status_code, 400
        )
        self.assertEqual(client.get(url + "?page=0").status_code, 400)
        self.assertEqual(client.get(url + "?page=1&page=2").status_code, 400)

    def test_archived_input_hides_batch_and_forbids_download(self):
        batch = self.generate()["batch"]
        self.current.archived_at = timezone.now()
        self.current.save(update_fields=["archived_at"])
        self.assertEqual(batch_services.listing(self.context, 1)["count"], 0)
        with self.assertRaises(AccessError) as denied:
            download(self.context, batch["id"])
        self.assertEqual(denied.exception.status, 404)

    def test_export_limit_counts_exact_csv_bytes_and_rejection_has_no_download_audit(self):
        batch = self.generate()["batch"]
        group = batch["groups"][0]["id"]
        content, _, _ = download(self.context, batch["id"], group)
        before = AuditEvent.objects.filter(action="workloads.download").count()
        with patch("workloads.export_files.MAX_EXPORT_BYTES", len(content) - 1):
            with self.assertRaises(AccessError) as too_large:
                download(self.context, batch["id"], group)
        self.assertEqual(too_large.exception.status, 409)
        self.assertEqual(AuditEvent.objects.filter(action="workloads.download").count(), before)
        with patch("workloads.export_files.MAX_EXPORT_BYTES", len(content)):
            self.assertEqual(download(self.context, batch["id"], group)[0], content)


class WorkloadClassificationTests(SimpleTestCase):
    def test_matching_only_normalizes_edges_and_unicode_not_case_or_inner_spaces(self):
        lookup = back_lookup(
            ["Back_Office_BA", "Gestiona_Com_BA_Final"], [["é", " COM "], ["BACK  A", "COM"]]
        )
        rows = [
            {"position": index, "category": "recepcionados", "values": [value]}
            for index, value in enumerate([" e\u0301 ", "É", "BACK A", "BACK  A"], 1)
        ]
        total, received, groups = classify(["Quiebre"], rows, lookup)
        self.assertEqual(total, {"com": 2, "non_com": 0, "ambiguous": 0, "unmatched": 2})
        self.assertEqual(received, total)
        self.assertEqual(sum(len(group["positions"]) for group in groups), 2)
