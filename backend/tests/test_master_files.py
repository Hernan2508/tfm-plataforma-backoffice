"""Bounded parser security and representative synthetic XLSX roundtrip."""

import csv
import io
import zipfile
from unittest.mock import patch
from uuid import uuid4

from django.test import SimpleTestCase
from openpyxl import Workbook

from access.errors import AccessError
from maestras.files import read_table, write_xlsx
from maestras.validation import fields_from_headers


class MasterFileTests(SimpleTestCase):
    def test_generated_csv_unicode_formula_prefixes_and_exact_xlsx_text(self):
        from maestras.job_operations import safe_csv

        cases = [
            leading + prefix + "1+1"
            for prefix in ("\uff1d", "\uff0b", "\uff0d", "\uff20")
            for leading in ("", " ", "\t", " \r\n", "\u3000", "\u00a0", "\ufeff ")
        ]
        for value in cases:
            with self.subTest(value=repr(value)):
                rows = [{field["id"]: value for field in self.fields}]
                with self.assertRaises(AccessError) as error:
                    safe_csv(self.fields, rows)
                self.assertEqual(error.exception.code, "validation_error")
                self.assertEqual(
                    error.exception.message, "El CSV contiene texto inseguro. Usa XLSX."
                )
                self.assertEqual(rows[0][self.fields[0]["id"]], value)
        rows = [{field["id"]: value for field in self.fields} for value in cases]
        _, actual = read_table(write_xlsx(self.fields, rows, {}), "xlsx")
        self.assertEqual([row[0] for row in actual], cases)
        harmless = "ＡＢＣ café \uff1d1+1"
        content = safe_csv(self.fields, [{field["id"]: harmless for field in self.fields}])
        exported = list(csv.reader(io.StringIO(content.decode("utf-8-sig"))))
        self.assertEqual(exported[1], [harmless] * len(self.fields))

    def test_xlsx_missing_trailing_optional_cells_remain_blank(self):
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Datos"
        sheet.append(["Back_Office_BA", "Periodo", "Extra"])
        sheet.append(["SYNTHETIC", "202610"])
        output = io.BytesIO()
        workbook.save(output)
        self.assertEqual(read_table(output.getvalue(), "xlsx")[1], [["SYNTHETIC", "202610", None]])

    def setUp(self):
        self.fields = fields_from_headers(
            uuid4(), "backs_agrupados", ["Back_Office_BA", "Periodo", "Extra"]
        )

    def test_export_dangerous_strings_are_text_and_metadata_is_bound(self):
        metadata = {
            "master_id": str(uuid4()),
            "schema_id": str(uuid4()),
            "revision": "2",
            "period": "2026-10",
        }
        cases = [
            "=1+1",
            "+1+1",
            "-1+1",
            "@SUM(1,1)",
            "\t=1+1",
            "00001234",
            "Café",
            "\r=1+1",
            "\r\n=1+1",
            "\n=1+1",
            "first\rsecond\r\nthird\nfourth",
        ]
        rows = [{f["id"]: value for f in self.fields} for value in cases]
        content = write_xlsx(self.fields, rows, metadata)
        headers, actual = read_table(content, "xlsx", expected_metadata=metadata)
        self.assertEqual(headers, [f["source_name"] for f in self.fields])
        self.assertEqual([r[0] for r in actual], cases)
        with self.assertRaises(AccessError) as error:
            read_table(content, "xlsx", expected_metadata={**metadata, "revision": "3"})
        self.assertEqual(error.exception.status, 409)

    def test_formula_cells_and_external_entities_and_zip_expansion_are_rejected(self):
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Datos"
        sheet.append(["Back_Office_BA", "Periodo"])
        sheet.append(["=1+1", "202610"])
        output = io.BytesIO()
        workbook.save(output)
        with self.assertRaises(AccessError):
            read_table(output.getvalue(), "xlsx")
        malicious = io.BytesIO()
        with zipfile.ZipFile(malicious, "w") as archive:
            archive.writestr(
                "xl/test.xml", '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///private">]><x>&e;</x>'
            )
        with self.assertRaises(AccessError):
            read_table(malicious.getvalue(), "xlsx")

    def test_csv_bounds_and_utf8_and_width_are_enforced(self):
        for content in (b"A,A\n1,2\n", b"A,B\n1\n", b"\xff", b"A\n" + b"x" * 32768):
            with self.subTest(size=len(content)), self.assertRaises(AccessError):
                read_table(content, "csv")

    def test_zip_expansion_and_disguised_macro_content_type_are_rejected(self):
        content = io.BytesIO()
        with zipfile.ZipFile(content, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("payload.txt", "x" * 2048)
        with patch("maestras.files.MAX_EXPANDED_BYTES", 1024), self.assertRaises(AccessError):
            read_table(content.getvalue(), "xlsx")
        content = io.BytesIO()
        with zipfile.ZipFile(content, "w") as archive:
            archive.writestr(
                "[Content_Types].xml",
                '<Types><Override ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>',
            )
        with self.assertRaises(AccessError):
            read_table(content.getvalue(), "xlsx")

    def test_representative_20000_rows_53_columns_roundtrip(self):
        names = ["Back_Office_BA", "Periodo", *[f"Column_{n}" for n in range(51)]]
        fields = fields_from_headers(uuid4(), "backs_agrupados", names)
        rows = (
            {f["id"]: f"QA-{row}-{column:02}" for column, f in enumerate(fields)}
            for row in range(20_000)
        )
        content = write_xlsx(fields, rows, {"kind": "synthetic"})
        headers, result = read_table(content, "xlsx")
        self.assertEqual(headers, names)
        self.assertEqual(len(result), 20_000)
        self.assertEqual(result[-1][-1], "QA-19999-52")
