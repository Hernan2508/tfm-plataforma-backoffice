"""Muestras fabricadas; encabezados semánticos, no fieldID ni fuentes operativas.

Los escenarios de API deberán resolver los fieldID desde el contrato y vincular
las revisiones que devuelva el servidor. No contiene hashes autorizados reales.
"""

import csv
import hashlib
import io
import unicodedata

MU_KEY_FIELDS = ("Quiebre", "Motivo", "SubMotivo", "SubNivel", "Estado_Tematico")
BACKS_KEY_FIELD = "Back_Office_BA"
PERIOD_FIELD = "Periodo"
TARGET_PERIOD = "2026-10"


def matrix_rows(period=TARGET_PERIOD):
    """Una base y cinco variantes: compartir cuatro componentes no es duplicidad."""
    base = {field: f"QA {field} A" for field in MU_KEY_FIELDS}
    base[PERIOD_FIELD] = period
    return [base, *[{**base, field: f"QA {field} B"} for field in MU_KEY_FIELDS]]


def matrix_duplicate_staging(period=TARGET_PERIOD):
    """Dos duplicados adicionales que deben seguir editables en staging."""
    rows = matrix_rows(period)
    return [*rows, dict(rows[0]), dict(rows[0])]


def matrix_unicode_cases(period=TARGET_PERIOD):
    base = {**matrix_rows(period)[0], "Quiebre": "Café QA"}
    return {
        "nfc_duplicate": [
            dict(base),
            {**base, "Quiebre": unicodedata.normalize("NFD", base["Quiebre"])},
        ],
        "trim_duplicate": [dict(base), {**base, "Motivo": f"  {base['Motivo']}  "}],
        "case_distinct": [dict(base), {**base, "Quiebre": "café QA"}],
        "empty_warning": [{**base, "SubNivel": ""}],
    }


def backs_rows(period=TARGET_PERIOD):
    return [
        {BACKS_KEY_FIELD: f"BACK-QA-{index:03}", PERIOD_FIELD: period, "Item": str(index)}
        for index in range(1, 4)
    ]


def backs_duplicate_staging(period=TARGET_PERIOD):
    rows = backs_rows(period)
    return [*rows, dict(rows[0])]


def csv_upload(rows, headers):
    """CSV sintético UTF-8; bytes originales utilizables para cotejar conservación."""
    output = io.StringIO(newline="")
    writer = csv.DictWriter(output, fieldnames=headers, extrasaction="raise")
    writer.writeheader()
    writer.writerows(rows)
    content = output.getvalue().encode("utf-8")
    return {
        "filename": "maestra-qa-sintetica.csv",
        "content": content,
        "sha256": hashlib.sha256(content).hexdigest(),
    }


def period_correction_sample():
    """Septiembre original y octubre esperado, sin modificar whitelist real."""
    original_rows = matrix_rows("202609")
    upload = csv_upload(original_rows, (*MU_KEY_FIELDS, PERIOD_FIELD))
    return {
        "original": upload,
        "source_period": "2026-09",
        "target_period": TARGET_PERIOD,
        "expected_rows": [
            {**row, PERIOD_FIELD: TARGET_PERIOD.replace("-", "")} for row in original_rows
        ],
    }


EXPORT_TEXT_CASES = (
    "=1+1",
    "+1+1",
    "-1+1",
    "@SUM(1,1)",
    "\t=1+1",
    "\r=1+1",
    "00001234",
    "Café QA",
    '<script>alert("QA")</script>',
)
