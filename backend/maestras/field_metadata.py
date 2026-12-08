"""Optional descriptions without invented definitions or value conversion."""

import unicodedata

from access.errors import AccessError
from access.validation import bounded_text

from .personal_schema import is_period

LIMITS = {"description": 500, "format_hint": 200, "example": 200}


def apply_metadata(field, supplied):
    for key, maximum in LIMITS.items():
        if key not in supplied:
            continue
        value = supplied[key]
        if value is None:
            field.pop(key, None)
        else:
            if not isinstance(value, str) or any(
                unicodedata.category(char).startswith("C") for char in value
            ):
                raise AccessError(
                    "validation_error", 400, "La descripción contiene texto no admitido."
                )
            field[key] = bounded_text(value, maximum)


def project_fields(fields):
    return [
        {**field, "is_period": is_period(field), **{key: field.get(key) for key in LIMITS}}
        for field in fields
    ]
