"""CSV upload registers immutable sources, never staging, with atomic private-file ownership."""

from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4, uuid5

from django.db import close_old_connections
from django.test import Client, TransactionTestCase, override_settings

from access import clock
from access.models import AuditEvent, Grant
from maestras import csv_source_services as services
from maestras import draft_services, source_storage
from maestras.models import Draft, ImportPreview, ImportRow, Maestra, MasterEvent, SourceFile
from maestras.source_storage import read_original
from operations.models import IdempotencyReceipt
from tests import test_csv_preparation as fixtures
from tests import test_matriz_unica_required_keys as policy


@override_settings(ALLOWED_HOSTS=["testserver"])
class CsvSourceRegistrationTests(TransactionTestCase):
    data = fixtures.CsvPreparationTests.data
    post = fixtures.CsvPreparationTests.post
    snapshot = fixtures.CsvPreparationTests.snapshot

    def setUp(self):
        fixtures.CsvPreparationTests.setUp(self)
        self.url = f"/api/v1/masters/{self.master.pk}/csv-sources"

    def test_valid_csv_only_registers_original_source_and_existing_reads_remain_authorized(self):
        before = self.snapshot()
        revision = self.master.revision
        content = fixtures.HEADER + b'SYNTHETIC-A,202609,"=1+1",001\n'
        response = self.post(content)
        self.assertEqual(response.status_code, 201, response.content)
        result = response.json()
        self.assertEqual(result["status"], "registered")
        self.assertNotIn("draft", result)
        self.assertNotIn("import", result)
        self.assertEqual(result["master_revision"], revision + 1)
        source = SourceFile.objects.get(pk=result["source"]["id"])
        self.assertEqual(source.status, "available")
        self.assertEqual(source.row_count, 1)
        self.assertEqual(source.sha256, sha256(content).hexdigest())
        self.assertEqual(read_original(source), content)
        self.assertEqual(source.registered_by, self.user)
        self.assertEqual(source.schema_id, self.master.initial_schema_id)
        self.assertNotIn("original_path", result["source"])
        self.assertEqual(Draft.objects.count(), 0)
        self.assertEqual(ImportPreview.objects.count(), 0)
        self.assertEqual(ImportRow.objects.count(), 0)
        self.assertEqual(self.snapshot()[1:3], before[1:3])  # No schema or rule snapshot writes.
        prefix = f"/api/v1/masters/{self.master.pk}/sources/{source.pk}"
        rows = self.client.get(prefix + "/rows").json()
        self.assertEqual(rows["count"], 1)
        self.assertEqual(rows["results"][0]["id"], str(uuid5(source.pk, "2")))
        self.assertEqual(self.client.get(prefix + "/export").status_code, 200)
        draft = draft_services.create_draft(
            self.context,
            self.master.pk,
            {
                "expected_revision": result["master_revision"],
                "period": "2026-09",
                "source_id": str(source.pk),
            },
        )
        self.assertEqual(draft.source_id, source.pk)
        self.assertEqual(read_original(source), content)
        Grant.objects.filter(user=self.user, capability="masters.read").delete()
        self.assertEqual(self.client.get(prefix + "/rows").status_code, 404)

    def test_rejected_structural_and_row_errors_do_not_create_models_or_files(self):
        before = self.snapshot()
        for content, status in (
            (b"", 400),
            (fixtures.HEADER, 400),
            (fixtures.HEADER + b"A,202609,\xff,001\n", 400),
            (b"Other,Periodo\nA,202609\n", 400),
            (b"Back_Office_BA;Periodo;Extra\nA;202609;x\n", 400),
            (fixtures.HEADER + b"A,202609,x,001\nA,202609,y,001\n", 200),
            (fixtures.HEADER + b"A,202608,x,001\n", 200),
        ):
            response = self.post(content)
            self.assertEqual(response.status_code, status, response.content)
            if status == 200:
                self.assertEqual(response.json()["status"], "rejected")
            self.assertEqual(self.snapshot(), before)

    def test_optional_blanks_register_without_warning_acknowledgment_or_staging(self):
        content = fixtures.HEADER + b"A,202609,,001\n"
        data = self.data()
        registered = self.post(content, data)
        self.assertEqual(registered.status_code, 201, registered.content)
        self.assertEqual(registered.json()["summary"]["warning_count"], 0)
        source = SourceFile.objects.get(pk=registered.json()["source"]["id"])
        self.assertEqual(source.diagnostics, [])
        self.assertEqual(read_original(source), content)
        self.assertEqual(Draft.objects.count(), 0)
        self.assertEqual(ImportPreview.objects.count(), 0)

    def test_receipt_replays_once_changed_payload_and_new_duplicate_requests_conflict(self):
        data = self.data()
        first = self.post(data=data)
        self.assertEqual(first.status_code, 201, first.content)
        before = self.snapshot()
        with patch.object(services, "inspect_csv", side_effect=AssertionError("No reparsing")):
            retry = self.post(data=data)
        self.assertEqual(retry.json(), first.json())
        self.assertEqual(self.snapshot(), before)
        Maestra.objects.filter(pk=self.master.pk).update(
            revision=first.json()["master_revision"] + 1
        )
        self.assertEqual(
            self.post(data=data).json()["master_revision"], first.json()["master_revision"] + 1
        )
        self.assertEqual(self.post(data=data, name="different.csv").status_code, 409)
        self.assertEqual(self.post(fixtures.VALID + b"B,202609,x,001\n", data).status_code, 409)
        self.assertEqual(self.post().status_code, 409)
        self.assertEqual(IdempotencyReceipt.objects.count(), 1)
        source = SourceFile.objects.get(pk=first.json()["source"]["id"])
        source.archived_at = clock.now()
        source.save(update_fields=["archived_at"])
        self.assertEqual(self.post().status_code, 409)
        self.assertEqual(self.post(data=data).status_code, 409)
        self.assertEqual(read_original(source), fixtures.VALID)

    def test_fresh_permissions_csrf_session_and_unknown_master_are_required(self):
        for capability in ("masters.read", "masters.edit", "masters.import"):
            grant = Grant.objects.get(user=self.user, capability=capability)
            grant.delete()
            self.assertEqual(self.post().status_code, 404)
            grant.pk = None
            grant.save(force_insert=True)
        self.assertEqual(Client().post(self.url, {}).status_code, 403)
        self.assertEqual(self.client.post(self.url, {}).status_code, 403)
        self.url = f"/api/v1/masters/{uuid4()}/csv-sources"
        self.assertEqual(self.post().status_code, 404)
        self.url = f"/api/v1/masters/{self.master.pk}/csv-sources"
        self.user.session_epoch += 1
        self.user.save(update_fields=["session_epoch"])
        self.assertEqual(self.post().status_code, 403)
        self.assertEqual(SourceFile.objects.count(), 1)

    def test_revocation_during_validation_and_before_replay_prevents_registration(self):
        original = services.inspect_csv

        def revoke(*args):
            result = original(*args)
            Grant.objects.filter(user=self.user, capability="masters.import").delete()
            return result

        with patch.object(services, "inspect_csv", side_effect=revoke):
            self.assertEqual(self.post().status_code, 404)
        self.assertEqual(SourceFile.objects.count(), 1)
        Grant.objects.create(
            user=self.user,
            scope=self.scope,
            resource_id=self.master.pk,
            capability="masters.import",
            granted_by=self.user,
        )
        data = self.data()
        self.assertEqual(self.post(data=data).status_code, 201)
        Grant.objects.filter(user=self.user, capability="masters.edit").delete()
        self.assertEqual(self.post(data=data).status_code, 404)

    def test_schema_or_revision_change_during_validation_is_not_committed(self):
        original = services.inspect_csv
        for change in ("revision", "schema"):

            def changed(*args):
                result = original(*args)
                if change == "revision":
                    Maestra.objects.filter(pk=self.master.pk).update(
                        revision=self.master.revision + 1
                    )
                else:
                    schema = self.master.initial_schema
                    schema.fields[-1]["label"] = "Changed label"
                    schema.save(update_fields=["fields"])
                return result

            with patch.object(services, "inspect_csv", side_effect=changed):
                self.assertEqual(self.post().status_code, 409)
        self.assertEqual(SourceFile.objects.count(), 1)
        self.assertEqual(IdempotencyReceipt.objects.count(), 0)

    def test_persistence_failure_compensates_only_new_file_and_rolls_back_every_model(self):
        before = self.snapshot()
        with patch.object(
            services, "record_receipt", side_effect=RuntimeError("Synthetic failure")
        ):
            with self.assertRaises(RuntimeError):
                services.register_csv(
                    self.context,
                    self.master.pk,
                    self.data(),
                    content=fixtures.VALID,
                    name="synthetic.csv",
                )
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(read_original(self.source), self.original)

    def test_storage_chmod_failure_removes_only_new_file_and_collision_preserves_existing(self):
        paths = sorted(Path(self.temp.name).iterdir())
        original = Path.chmod

        def failure(path, mode):
            if mode == 0o400:
                raise OSError("Synthetic chmod failure")
            return original(path, mode)

        with patch.object(Path, "chmod", failure):
            with self.assertRaises(OSError):
                source_storage.store_original(fixtures.VALID, "csv")
        self.assertEqual(sorted(Path(self.temp.name).iterdir()), paths)
        with patch.object(
            source_storage, "uuid4", return_value=Path(self.source.original_path).stem
        ):
            with self.assertRaises(FileExistsError):
                source_storage.store_original(b"different", "csv")
        self.assertEqual(read_original(self.source), self.original)

    def test_multipart_allowlist_size_ack_and_filename_boundaries(self):
        before = self.snapshot()
        for data in (
            {"acknowledge_warnings": "yes"},
            {"draft_id": str(uuid4())},
            {"expected_revision": -1},
            {"extra": "x"},
            {"period": "2026-13"},
        ):
            self.assertEqual(self.post(data=self.data() | data).status_code, 400)
        self.assertEqual(self.post(name="unsafe.xlsx").status_code, 400)
        self.assertEqual(
            self.post(data=self.data() | {"period": ["2026-09", "2026-09"]}).status_code, 400
        )
        with patch("maestras.csv_preparation_api.MAX_FILE_BYTES", 10):
            self.assertEqual(self.post().status_code, 413)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(services.safe_name("C:\\private\\../folder/na\x00me.CSV"), "name.csv")
        self.assertEqual(len(services.safe_name("A" * 300 + ".csv")), 255)

    def test_concurrent_same_request_registers_exactly_one_source_file_audit_and_receipt(self):
        data = self.data()
        barrier = Barrier(2)
        original = services.inspect_csv
        before = SourceFile.objects.count()
        paths = list(Path(self.temp.name).iterdir())

        def inspect(*args):
            result = original(*args)
            barrier.wait(timeout=15)
            return result

        def run():
            close_old_connections()
            try:
                result = services.register_csv(
                    self.context, self.master.pk, data, content=fixtures.VALID, name="synthetic.csv"
                )
                return result["source"].pk
            finally:
                close_old_connections()

        with (
            patch.object(services, "inspect_csv", side_effect=inspect),
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            results = [future.result(timeout=25) for future in [pool.submit(run), pool.submit(run)]]
        self.assertEqual(results[0], results[1])
        self.assertEqual(SourceFile.objects.count(), before + 1)
        self.assertEqual(len(list(Path(self.temp.name).iterdir())), len(paths) + 1)
        self.assertEqual(IdempotencyReceipt.objects.count(), 1)
        self.assertEqual(MasterEvent.objects.count(), 2)  # Fixture source plus this registration.
        self.assertEqual(
            AuditEvent.objects.filter(action="master.source.register", outcome="success").count(), 2
        )


@override_settings(ALLOWED_HOSTS=["testserver"])
class MatrizUnicaSourceRegistrationTests(TransactionTestCase):
    data = fixtures.CsvPreparationTests.data
    post = fixtures.CsvPreparationTests.post
    snapshot = fixtures.CsvPreparationTests.snapshot

    def setUp(self):
        policy.MatrizUnicaPolicyTests.setUp(self)
        self.url = f"/api/v1/masters/{self.master.pk}/csv-sources"

    def test_required_keys_reject_and_optional_blanks_and_whitespace_register_without_ack(self):
        before = self.snapshot()
        for index in range(5):
            row = [*policy.CELLS]
            row[index] = " "
            response = self.post(policy.csv_content([row]))
            self.assertEqual(response.status_code, 200, response.content)
            self.assertEqual(response.json()["status"], "rejected")
            self.assertEqual(response.json()["diagnostics"][0]["code"], "required_key_blank")
            self.assertEqual(self.snapshot(), before)
        row = [*policy.CELLS]
        row[1] = " M "
        content = policy.csv_content([row])
        response = self.post(content)
        self.assertEqual(response.status_code, 201, response.content)
        body = response.json()
        self.assertEqual(body["summary"]["warning_count"], 0)
        self.assertEqual(body["observation_summary"]["key_whitespace"]["record_count"], 1)
        self.assertEqual(read_original(SourceFile.objects.get(pk=body["source"]["id"])), content)
        self.assertEqual(Draft.objects.count(), 0)
        self.assertEqual(ImportPreview.objects.count(), 0)
