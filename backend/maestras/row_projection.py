"""Shared data projections independent of HTTP adapters."""

from .field_metadata import project_fields
from .validation import active_fields


def schema(value):
    return {
        "id": str(value.pk),
        "fields": project_fields(value.fields),
        "created_at": value.created_at.isoformat(),
    }


def row(value, fields):
    return {
        "id": str(value.row_id),
        "values": {f["id"]: value.values.get(f["id"]) for f in active_fields(fields)},
    }


def import_row(value, fields):
    return {
        **row(value, fields),
        "diagnostics": value.diagnostics,
        "source_row_number": None if value.locally_created else value.source_row,
    }
