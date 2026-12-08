"""Strict bounded JSON parsing only for the eight structured read operations."""

import json

from .errors import AccessError

READ_QUERY_OPERATIONS = frozenset(
    f"queryMaster{kind}{suffix}"
    for kind in ("Draft", "Version", "Import", "Source")
    for suffix in ("Rows", "ColumnValues")
)
MAX_READ_BODY = 8192


def unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise AccessError("validation_error")
        result[key] = value
    return result


def load_read_body(raw, *, max_bytes=MAX_READ_BODY):
    if len(raw) > max_bytes:
        raise AccessError("validation_error", 400, "La consulta supera el límite permitido.")
    try:
        text = raw.decode("utf-8")
        depth = 0
        quoted = escaped = False
        for char in text:
            if quoted:
                if escaped:
                    escaped = False
                elif char == "\\":
                    escaped = True
                elif char == '"':
                    quoted = False
            elif char == '"':
                quoted = True
            elif char in "[{":
                depth += 1
                if depth > 8:
                    raise AccessError("validation_error")
            elif char in "]}":
                depth -= 1
        result = json.loads(text, object_pairs_hook=unique_pairs)
        pending = [result]
        while pending:
            value = pending.pop()
            if isinstance(value, str):
                value.encode("utf-8")
                if "\x00" in value:
                    raise AccessError("validation_error")
            elif isinstance(value, dict):
                pending.extend(value)
                pending.extend(value.values())
            elif isinstance(value, list):
                pending.extend(value)
        return result
    except (ValueError, UnicodeError, RecursionError):
        raise AccessError("validation_error") from None
