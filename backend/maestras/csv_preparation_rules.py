"""Bounded CSV diagnostics before any editable work or original file is persisted."""

from uuid import uuid4

from access.errors import AccessError

from .files import read_table
from .import_services import diagnose_import_rows
from .models import ImportRow
from .observation_summary import present_observation_summary, validation_counts
from .validation import active_fields, key_hash

MESSAGES = {
    "duplicate_dni": "Hay registros con el mismo DNI; se conservan todos.",
    "duplicate_row": "Hay filas idénticas; se conservan todas.",
    "period_mismatch": "El periodo de estas filas no coincide con el seleccionado.",
    "duplicate_key": "Hay filas que repiten la clave de la maestra.",
    "blank_value": "Hay campos vacíos que requieren revisión.",
    "required_key_blank": "Completa los cinco campos de la clave temática en cada registro.",
    "required_field_blank": "Completa Periodo, Back_Office_BA e Item en cada registro.",
}


def inspect_csv(content, fields, period):
    try:
        headers, values = read_table(content, "csv")
    except AccessError as error:
        if error.code != "validation_error":
            raise
        raise AccessError(
            "validation_error",
            400,
            "No se pudo leer el CSV. Usa UTF-8, comas y el mismo número de columnas que la plantilla.",
        ) from None
    active = active_fields(fields)
    if headers != [field["source_name"] for field in active]:
        raise AccessError(
            "validation_error", 400, "Las columnas no coinciden con la plantilla de la maestra."
        )
    if not values:
        raise AccessError(
            "validation_error",
            400,
            "El archivo no contiene registros. Añade datos debajo de la cabecera.",
        )
    rows = []
    for number, cells in enumerate(values, start=2):
        row_id = uuid4()
        mapped = {field["id"]: value for field, value in zip(active, cells, strict=True)}
        rows.append(
            ImportRow(
                source_row=number,
                values=mapped,
                original_values=dict(mapped),
                row_id=row_id,
                key_hash=key_hash(fields, mapped, row_id=row_id),
            )
        )
    summary, diagnostics = diagnose_import_rows(fields, period, rows)
    return rows, summary, diagnostics


def rejection(summary, diagnostics, rows, fields):
    numbers = {str(row.row_id): row.source_row for row in rows}
    names = {field["id"]: field["source_name"] for field in fields}
    return {
        "status": "rejected",
        "summary": validation_counts(summary),
        "observation_summary": present_observation_summary(summary),
        "diagnostics": [
            {
                "code": item["code"],
                "severity": item["severity"],
                "message": MESSAGES[item["code"]],
                "count": item["count"],
                "row_numbers": [numbers[row] for row in item["row_ids"][:10]],
                "fields": [names[field] for field in item["field_ids"][:10]],
            }
            for item in diagnostics[:20]
        ],
    }
