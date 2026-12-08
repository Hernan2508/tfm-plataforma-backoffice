"""One validated text-filter definition for database rows and private source previews."""

import json

from django.db.models.fields.json import KeyTextTransform

from access.errors import AccessError

from .validation import active_fields

MAX_COLUMN_FILTERS = 20
MAX_FILTER_TEXT = 150
MAX_FILTER_BYTES = 8 * 1024


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise AccessError("validation_error")
        result[key] = value
    return result


def column_filters(raw, fields):
    if raw is None:
        return {}
    if not isinstance(raw, str):
        raise AccessError("validation_error")
    try:
        if len(raw.encode("utf-8")) > MAX_FILTER_BYTES:
            raise AccessError("validation_error")
        values = json.loads(raw, object_pairs_hook=unique_object)
    except (ValueError, UnicodeError, RecursionError):
        raise AccessError("validation_error") from None
    allowed = {field["id"] for field in active_fields(fields)}
    if not isinstance(values, dict) or len(values) > MAX_COLUMN_FILTERS or set(values) - allowed:
        raise AccessError("validation_error", 400, "Revisa las columnas y filtros permitidos.")
    if any(
        not isinstance(text, str) or len(text) > MAX_FILTER_TEXT or "\x00" in text
        for text in values.values()
    ):
        raise AccessError("validation_error")
    return {field: text.strip() for field, text in values.items() if text.strip()}


def filter_queryset(records, values):
    for index, (field, text) in enumerate(values.items()):
        alias = f"master_column_filter_{index}"
        records = records.alias(**{alias: KeyTextTransform(field, "values")}).filter(
            **{alias + "__icontains": text}
        )
    return records


def matches_source(row, fields, columns, query):
    values = {field["id"]: value for field, value in zip(fields, row, strict=True)}

    def text(value):
        return "" if value is None else str(value).upper()

    return all(needle.upper() in text(values[field]) for field, needle in columns.items()) and (
        not query or any(query.upper() in text(value) for value in row)
    )
