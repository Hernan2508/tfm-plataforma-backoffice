"""Synthetic ZIP ingestion: bounded parsing, atomicity and current-owner isolation."""

import io
import json
import stat
import zipfile
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import close_old_connections
from django.test import Client, SimpleTestCase, TransactionTestCase, override_settings
from jsonschema import Draft202012Validator

from access.context import OperationContext
from access.contracts import contract
from access.errors import AccessError
from access.models import AuditEvent, LoginSession, Scope, User
from workloads import services
from workloads.models import PretemporalLoad, PretemporalRow
from workloads.parser import InvalidArchive, parse_archive


def zipped(
    content="Ticket,estado,requerimiento\nSYN-1,Recepcionado,REQ-1\nSYN-1,PENDIENTE,REQ-2\n",
    name="synthetic.csv",
):
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(name, content)
    return result.getvalue()


class PretemporalParserTests(SimpleTestCase):
    def test_complete_requirements_and_duplicate_tickets_are_preserved(self):
        parsed = parse_archive(zipped())
        self.assertEqual(parsed.errors, [])
        self.assertEqual(len(parsed.rows), 2)
        self.assertEqual(parsed.counts, {"recepcionados": 1, "pendientes": 1, "otros": 0})
        self.assertEqual(parsed.rows[0]["values"][2], "REQ-1")

    def test_missing_ticket_errors_are_grouped_and_bounded_without_values(self):
        parsed = parse_archive(
            zipped("Ticket,estado,requerimiento\n" + ",PENDIENTE,PRIVATE-VALUE\n" * 100)
        )
        self.assertEqual(len(parsed.errors), 1)
        self.assertEqual(parsed.errors[0]["count"], 100)
        self.assertEqual(len(parsed.errors[0]["examples"]), 10)
        self.assertNotIn("PRIVATE-VALUE", json.dumps(parsed.errors))

    def test_omissions_preserve_counts_source_rows_and_nonblank_values(self):
        parsed = parse_archive(
            zipped(
                "Ticket,estado,requerimiento\n"
                "SYN-0,PENDIENTE,\nSYN-1,Recepcionado, \t\u00a0\n"
                "SYN-2,PENDIENTE,REQ-1\nSYN-3,Recepcionado,0\n"
            )
        )
        self.assertEqual((parsed.records, parsed.omitted), (4, 2))
        self.assertEqual(parsed.errors, [])
        self.assertEqual(parsed.counts, {"pendientes": 1, "recepcionados": 1, "otros": 0})
        self.assertEqual([row["source_row"] for row in parsed.rows], [4, 5])
        self.assertEqual(parsed.rows[1]["values"][2], "0")

    def test_omitted_rows_still_count_towards_limit_and_validate_ticket(self):
        payload = zipped("Ticket,estado,requerimiento\nSYN-1,PENDIENTE,\n,PENDIENTE,\n")
        with patch("workloads.parser.MAX_ROWS", 1), self.assertRaises(InvalidArchive):
            parse_archive(payload)
        parsed = parse_archive(payload)
        self.assertEqual(parsed.errors[0]["code"], "ticket_required")
        self.assertEqual((parsed.records, parsed.omitted), (2, 2))

    def test_all_omitted_or_missing_requirement_header_rejected(self):
        for content in (
            "Ticket,estado,requerimiento\nSYN-1,PENDIENTE,\n",
            "Ticket,estado\nSYN-1,PENDIENTE\n",
        ):
            with self.subTest(content=content), self.assertRaises(InvalidArchive):
                parse_archive(zipped(content))

    def test_invalid_structures_rejected(self):
        for content in (
            b"not-zip",
            zipped(""),
            zipped("Ticket,estado\n"),
            zipped("Ticket,Ticket,estado\nx,x,x"),
            zipped("Ticket;estado\nx;x"),
            zipped("Ticket,estado\nx,\x00"),
        ):
            with self.subTest(length=len(content)), self.assertRaises(InvalidArchive):
                parse_archive(content)

    def test_paths_and_other_files_rejected(self):
        for name in (
            "../synthetic.csv",
            "/synthetic.csv",
            "C:/synthetic.csv",
            "nested.zip",
            "a.xlsx",
        ):
            with self.subTest(name=name), self.assertRaises(InvalidArchive):
                parse_archive(zipped(name=name))
        with self.assertRaises(InvalidArchive):
            parse_archive(zipped(name="nested/x.csv").replace(b"nested/x.csv", b"nested\\x.csv"))

    def test_symlink_is_rejected(self):
        content = io.BytesIO()
        with zipfile.ZipFile(content, "w") as archive:
            member = zipfile.ZipInfo("link.csv")
            member.external_attr = (stat.S_IFLNK | 0o777) << 16
            archive.writestr(member, "target")
        with self.assertRaises(InvalidArchive):
            parse_archive(content.getvalue())

    def test_expanded_limit_and_record_limit(self):
        for bound, value in (("MAX_EXPANDED", 10), ("MAX_ROWS", 1), ("MAX_MEMBERS", 0)):
            with (
                self.subTest(bound=bound),
                patch("workloads.parser." + bound, value),
                self.assertRaises(InvalidArchive),
            ):
                parse_archive(zipped())

    def test_unknown_empty_state_preserved_and_column_errors_reported(self):
        parsed = parse_archive(
            zipped("Ticket,estado,requerimiento\nSYN-1,,REQ-1\nSYN-2,Cerrado,REQ-2\nSYN-3\n")
        )
        self.assertEqual(parsed.counts["otros"], 3)
        self.assertEqual(parsed.errors[0]["code"], "columns")

    def test_mismatched_headers_and_invalid_utf8_rejected(self):
        content = io.BytesIO()
        with zipfile.ZipFile(content, "w") as archive:
            archive.writestr("a.csv", "Ticket,estado\na,PENDIENTE\n")
            archive.writestr("b.csv", "estado,Ticket\nPENDIENTE,b\n")
        for value in (content.getvalue(), zipped(b"Ticket,estado\n\xff,PENDIENTE\n")):
            with self.assertRaises(InvalidArchive):
                parse_archive(value)


@override_settings(ALLOWED_HOSTS=["testserver"])
class PretemporalPersistenceTests(TransactionTestCase):
    def setUp(self):
        self.scope = Scope.objects.create(name="Synthetic Pretemporal area")
        self.user = User.objects.create_user(
            "pretemporal-owner@tfm.test", scope=self.scope, status="active"
        )
        self.other = User.objects.create_user(
            "pretemporal-other@tfm.test", scope=self.scope, status="active"
        )
        self.context = OperationContext(self.user.pk, self.user.session_epoch, uuid4())

    def register(self, payload=None):
        return services.register(self.context, "synthetic.zip", payload or zipped())

    def test_atomic_complete_registration_retry_and_contract(self):
        payload = zipped()
        result = self.register(payload)
        self.assertFalse(result["reused"])
        schema = {
            **contract()["components"]["schemas"]["PretemporalUpload"],
            "components": contract()["components"],
        }
        Draft202012Validator(schema).validate(result)
        load = PretemporalLoad.objects.get()
        self.assertEqual(bytes(load.archive), payload)
        self.assertEqual(load.rows.count(), 2)
        second = self.register(bytes(load.archive))
        self.assertTrue(second["reused"])
        self.assertEqual(PretemporalLoad.objects.count(), 1)
        self.assertEqual(AuditEvent.objects.filter(action="pretemporal.upload").count(), 1)

    def test_bad_ticket_does_not_persist_any_load(self):
        result = self.register(zipped("Ticket,estado,requerimiento\n,PENDIENTE,REQ-1\n"))
        self.assertIsNone(result["batch"])
        self.assertEqual(PretemporalLoad.objects.count(), 0)
        self.assertEqual(PretemporalRow.objects.count(), 0)

    def test_omissions_are_persisted_and_retry_does_not_duplicate(self):
        payload = zipped(
            "Ticket,estado,requerimiento\n"
            "SYN-1,Recepcionado,REQ-1\nSYN-2,PENDIENTE,\nSYN-3,PENDIENTE,REQ-3\n"
        )
        first = self.register(payload)
        second = self.register(payload)
        self.assertEqual(first["records"], 3)
        self.assertEqual(first["batch"]["omitted_records"], 1)
        self.assertEqual(first["batch"], second["batch"])
        self.assertTrue(second["reused"])
        self.assertEqual(second["records"], 3)
        load = PretemporalLoad.objects.get()
        self.assertEqual(bytes(load.archive), payload)
        self.assertEqual(
            list(load.rows.order_by("position").values_list("ticket", flat=True)),
            ["SYN-1", "SYN-3"],
        )

    def test_new_policy_preserves_legacy_load_instead_of_reusing_it(self):
        import hashlib

        payload = zipped()
        old = PretemporalLoad.objects.create(
            owner=self.user,
            filename="legacy.zip",
            sha256=hashlib.sha256(payload).hexdigest(),
            headers=["Ticket", "estado", "requerimiento"],
            files=1,
            counts={"recepcionados": 1, "pendientes": 1, "otros": 0},
            archive=payload,
        )
        result = self.register(payload)
        self.assertFalse(result["reused"])
        self.assertNotEqual(result["batch"]["id"], str(old.pk))
        self.assertEqual(PretemporalLoad.objects.count(), 2)

    def test_failure_mid_commit_rolls_back_original_and_rows(self):
        with patch("workloads.services.event", side_effect=RuntimeError("synthetic failure")):
            with self.assertRaises(RuntimeError):
                self.register()
        self.assertEqual(PretemporalLoad.objects.count(), 0)
        self.assertEqual(PretemporalRow.objects.count(), 0)

    def test_owner_isolation_and_revocation(self):
        identifier = self.register()["batch"]["id"]
        other = OperationContext(self.other.pk, self.other.session_epoch, uuid4())
        self.assertEqual(services.listing(other, 1)["count"], 0)
        with self.assertRaises(AccessError) as denied:
            services.rows(other, identifier, "pendientes", "", 1)
        self.assertEqual(denied.exception.status, 404)
        self.user.session_epoch += 1
        self.user.save(update_fields=["session_epoch"])
        with self.assertRaises(AccessError):
            services.rows(self.context, identifier, "pendientes", "", 1)

    def test_pagination_classification_search_and_provenance(self):
        content = "Ticket,estado,requerimiento\n" + "".join(
            f"SYN-{n},PENDIENTE,REQ-{n}\n" for n in range(103)
        )
        identifier = self.register(zipped(content))["batch"]["id"]
        result = services.rows(self.context, identifier, "pendientes", "", 3)
        self.assertEqual(result["count"], 103)
        self.assertEqual(len(result["results"]), 3)
        self.assertEqual(result["results"][0]["source_row"], 102)
        self.assertEqual(
            services.rows(self.context, identifier, "recepcionados", "", 1)["count"], 0
        )
        self.assertEqual(
            services.rows(self.context, identifier, "pendientes", "SYN-102", 1)["count"], 1
        )

    def test_concurrent_identical_upload_creates_once(self):
        barrier = Barrier(2)
        payload = zipped()

        def run():
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                return services.register(self.context, "synthetic.zip", payload)["batch"]["id"]
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(run) for _ in range(2)]
            identifiers = [future.result(timeout=30) for future in futures]
        self.assertEqual(len(set(identifiers)), 1)
        self.assertEqual(PretemporalRow.objects.count(), 2)

    def test_actual_http_auth_csrf_and_query_validation(self):
        client = Client(enforce_csrf_checks=True)
        url = "/api/v1/workloads/pretemporal"
        self.assertEqual(client.get(url).status_code, 403)
        client.force_login(self.user)
        session = client.session
        session.save()
        LoginSession.objects.create(
            user=self.user,
            key=session.session_key,
            epoch=self.user.session_epoch,
        )
        self.assertEqual(
            client.post(url, {"file": SimpleUploadedFile("synthetic.zip", zipped())}).status_code,
            403,
        )
        client.get("/api/v1/auth/csrf")
        response = client.post(
            url,
            {"file": SimpleUploadedFile("synthetic.zip", zipped())},
            HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(client.get(url + "?page=-1").status_code, 400)
        identifier = response.json()["batch"]["id"]
        self.assertEqual(client.get(url + f"/{identifier}/rows?category=invalid").status_code, 400)
