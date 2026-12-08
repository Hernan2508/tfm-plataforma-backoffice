"""Synthetic new-job export safety assertions; execution awaits stable worker hook.

CSV quoting is not a formula defence. Apply assert_rejected_csv_job to the
terminal job returned by the new worker, never to legacy original downloads.
No worker, database, spreadsheet application or external link is started here.
"""

import io

from django.test import SimpleTestCase
from maestras.files import write_xlsx
from openpyxl import load_workbook

FORMULA_TEXT_CASES = (
    '=HYPERLINK("https://example.invalid/qa","QA")',
    "+1+1",
    "-1+1",
    "@SUM(1,1)",
    "\uff1d1+1",  # Fullwidth equals sign (U+FF1D).
    "\uff0b1+1",  # Fullwidth plus sign (U+FF0B).
    "\uff0d1+1",  # Fullwidth hyphen-minus (U+FF0D).
    "\uff20SUM(1,1)",  # Fullwidth commercial at (U+FF20).
    "\t=1+1",
    "\r=1+1",
    "\n=1+1",
    "\t+1+1",
    "\r@SUM(1,1)",
)


def assert_rejected_csv_job(case, job, expected_message=None):
    """Use for each hostile value separately after the new export worker runs.

    Compare expected_message across all values to enforce a static error. The
    caller must also assert download returns 409 with no generated CSV bytes.
    """
    case.assertEqual(job["status"], "failed")
    case.assertIsNone(job["result"])
    case.assertEqual(set(job["error"]), {"code", "message"})
    case.assertEqual(job["error"]["code"], "validation_error")
    message = job["error"]["message"]
    case.assertIn("xlsx", message.lower())
    for value in FORMULA_TEXT_CASES:
        case.assertNotIn(value, message)
    if expected_message is not None:
        case.assertEqual(message, expected_message)
    return message


class ExportFormulaTextPreparation(SimpleTestCase):
    def test_xlsx_writer_preserves_formula_like_values_as_text(self):
        fields = [{"id": "qa-value", "source_name": "Valor QA", "retired": False}]
        rows = [{"qa-value": value} for value in FORMULA_TEXT_CASES]
        content = write_xlsx(fields, rows, {})
        workbook = load_workbook(io.BytesIO(content), data_only=False)
        try:
            cells = list(workbook["Datos"].iter_rows(min_row=2))
            self.assertEqual(len(cells), len(FORMULA_TEXT_CASES))
            for row, original in zip(cells, FORMULA_TEXT_CASES, strict=True):
                with self.subTest(value=repr(original)):
                    self.assertEqual(row[0].value, original)
                    self.assertEqual(row[0].data_type, "s")
                    self.assertEqual(row[0].number_format, "@")
        finally:
            workbook.close()
