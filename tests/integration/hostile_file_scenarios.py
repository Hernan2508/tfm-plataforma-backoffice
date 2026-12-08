"""Parser-only hostile-file deltas. No database, files on disk, SMTP or network.

Prepared for the existing Django test selection after root authorizes execution.
Existing backend tests already cover formula, XXE and macro basics; these cases
keep an otherwise valid workbook so rejection is not caused by a broken fixture.
"""

import io
import re
import warnings
import zipfile
from unittest.mock import patch

from django.test import SimpleTestCase
from openpyxl import Workbook

from access.errors import AccessError
from maestras.files import read_table


def workbook_bytes(*, extra_physical_cell=False):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Datos"
    sheet.append(["Back_Office_BA", "Periodo", "Extra"])
    sheet.append(["QA", "202610", "texto", *(["fuera"] if extra_physical_cell else [])])
    output = io.BytesIO()
    workbook.save(output)
    workbook.close()
    return output.getvalue()


def amended_zip(content, additions=(), replacements=None):
    output = io.BytesIO()
    with (
        zipfile.ZipFile(io.BytesIO(content)) as original,
        zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as target,
    ):
        for item in original.infolist():
            data = original.read(item.filename)
            if replacements and item.filename in replacements:
                data = replacements[item.filename](data)
            target.writestr(item.filename, data)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            for name, data in additions:
                target.writestr(name, data)
    return output.getvalue()


class HostileFileDeltaTests(SimpleTestCase):
    def setUp(self):
        self.content = workbook_bytes()
        # Deliberately prove the base is valid before amending the ZIP.
        headers, rows = read_table(self.content, "xlsx")
        self.assertEqual((len(headers), len(rows)), (3, 1))
        connection_guard = patch(
            "socket.create_connection",
            side_effect=AssertionError("Network forbidden in parser-only QA"),
        )
        connection_guard.start()
        self.addCleanup(connection_guard.stop)

    def assert_rejected_before_workbook_loader(self, content):
        with patch("maestras.files.load_workbook") as loader:
            with self.assertRaises(AccessError) as failure:
                read_table(content, "xlsx")
        self.assertEqual(failure.exception.status, 400)
        loader.assert_not_called()

    def test_valid_container_rejects_duplicate_names_and_entry_limit_before_loading(
        self,
    ):
        with zipfile.ZipFile(io.BytesIO(self.content)) as archive:
            duplicate = archive.read("xl/workbook.xml")
            current_count = len(archive.infolist())
        cases = {
            "duplicate-name": [("xl/workbook.xml", duplicate)],
            "1001-entries": [
                (f"qa-extra/{number}.txt", b"QA")
                for number in range(1001 - current_count)
            ],
        }
        for name, additions in cases.items():
            with self.subTest(case=name):
                self.assert_rejected_before_workbook_loader(
                    amended_zip(self.content, additions)
                )

    def test_valid_container_rejects_traversal_and_external_relationships(self):
        cases = [
            [("../qa-never-extract.txt", b"QA")],
            [("/qa-never-extract.txt", b"QA")],
            [("xl/../qa-never-extract.txt", b"QA")],
            [
                (
                    "xl/_rels/qa.rels",
                    b'<Relationships><Relationship TargetMode="External" '
                    b'Target="https://qa.invalid/never-connect" /></Relationships>',
                )
            ],
        ]
        for index, additions in enumerate(cases):
            with self.subTest(case=index):
                self.assert_rejected_before_workbook_loader(
                    amended_zip(self.content, additions)
                )

    def test_lying_dimensions_do_not_hide_extra_physical_cells(self):
        content = amended_zip(
            workbook_bytes(extra_physical_cell=True),
            replacements={
                "xl/worksheets/sheet1.xml": lambda data: re.sub(
                    rb'<dimension ref="[^"]+"', b'<dimension ref="A1"', data
                )
            },
        )
        with patch("maestras.files.MAX_COLUMNS", 3):
            with self.assertRaises(AccessError) as failure:
                read_table(content, "xlsx")
        self.assertEqual(failure.exception.status, 400)

    def test_utf8_byte_boundary_is_independent_of_cell_character_count(self):
        payload = b"A\n" + ("é" * 8).encode("utf-8")
        with patch("maestras.files.MAX_FILE_BYTES", len(payload)):
            _, rows = read_table(payload, "csv")
            self.assertEqual(len(rows[0][0]), 8)
            with self.assertRaises(AccessError) as failure:
                read_table(payload + b"\n", "csv")
        self.assertEqual(failure.exception.status, 400)

    def test_truncated_zip_rejects_without_exposing_parser_details(self):
        self.assert_rejected_before_workbook_loader(self.content[:-22])
