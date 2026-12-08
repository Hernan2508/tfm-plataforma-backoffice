"""Text-only schemas and case-sensitive business-key validation."""

import hashlib
import json
import re
import unicodedata
from collections import defaultdict
from datetime import date
from uuid import UUID, uuid5

from access.errors import AccessError

from .personal_schema import HEADERS as PERSONAL_HEADERS
from .personal_schema import is_period, is_personal

MAX_ROWS = 30_000
MAX_COLUMNS = 100
MAX_CELL = 32_767
KEY_NAMES = {
    "matriz_unica": ("Quiebre", "Motivo", "SubMotivo", "SubNivel", "Estado_Tematico"),
    "backs_agrupados": ("Back_Office_BA",),
    "personal": (),
}


def period_value(value, kind=None):
    monthly = isinstance(value, str) and re.fullmatch(r"[0-9]{4}-(0[1-9]|1[0-2])", value)
    daily = isinstance(value, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value)
    if (
        (kind == "personal" and not daily)
        or (kind not in (None, "personal") and not monthly)
        or not (monthly or daily)
    ):
        raise AccessError("validation_error", 400, "Periodo no válido.")
    try:
        date.fromisoformat(value if daily else value + "-01")
    except ValueError:
        raise AccessError("validation_error", 400, "Periodo no válido.") from None
    return value


def expected_revision(actual, expected):
    if type(expected) is not int or expected < 0:
        raise AccessError("validation_error")
    if actual != expected:
        raise AccessError("conflict", 409, "El recurso cambió; actualiza antes de guardar.")


def fingerprint(value):
    encoded = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def fields_from_headers(master_id, kind, headers):
    if (
        not headers
        or len(headers) > MAX_COLUMNS
        or len(set(headers)) != len(headers)
        or any(not isinstance(h, str) or not h.strip() or len(h) > 150 for h in headers)
        or kind not in KEY_NAMES
        or (kind == "personal" and tuple(headers) != PERSONAL_HEADERS)
        or (kind != "personal" and not set((*KEY_NAMES[kind], "Periodo")).issubset(headers))
    ):
        raise AccessError("validation_error", 400, "Cabeceras incompatibles con la maestra.")
    return [
        {
            "id": str(uuid5(UUID(str(master_id)), h)),
            "label": h,
            "source_name": h,
            "type": "string",
            "is_key": h in KEY_NAMES[kind],
            "retired": False,
            **({"is_period": True} if kind == "personal" and h == "Fecha" else {}),
        }
        for h in headers
    ]


def active_fields(fields):
    return [field for field in fields if not field["retired"]]


def row_values(fields, supplied, period, *, base=None):
    active = {f["id"]: f for f in active_fields(fields)}
    if not isinstance(supplied, dict) or set(supplied) - active.keys():
        raise AccessError("validation_error", 400, "Campos no válidos.")
    result = dict(base or {})
    for key, value in supplied.items():
        if value is not None and (
            not isinstance(value, str) or len(value) > MAX_CELL or "\x00" in value
        ):
            raise AccessError("validation_error", 400, "Valor de texto no válido.")
        if is_period(active[key]) and value != period.replace("-", ""):
            raise AccessError("validation_error", 400, "Periodo se genera desde el borrador.")
        result[key] = value
    for key, field in active.items():
        if is_period(field):
            result[key] = period.replace("-", "")
        else:
            result.setdefault(key, None)
    return result


def key_hash(fields, values, *, row_id=None):
    if is_personal(fields):
        if row_id is None:
            raise AccessError("validation_error", 400, "La fila requiere una identidad técnica.")
        return fingerprint(["personal-row", str(row_id)])
    return fingerprint(
        [
            unicodedata.normalize("NFC", values.get(f["id"]) or "").strip()
            for f in fields
            if f["is_key"]
        ]
    )


def diagnostic(code, severity, row_ids=(), field_ids=(), *, count=None):
    rows = list(row_ids)
    return {
        "code": code,
        "severity": severity,
        "row_ids": [str(r) for r in rows[:100]],
        "field_ids": list(field_ids)[:100],
        "count": len(rows) if count is None else count,
    }


def diagnose(fields, rows, *, extra=(), quality_snapshot=None, period=None):
    from .quality_rules import blank_rule, require_supported

    if is_personal(fields):
        from .personal_rules import diagnose_personal

        require_supported(quality_snapshot, fields)
        summary, diagnostics, _ = diagnose_personal(fields, rows, period=period, extra=extra)
        return summary, diagnostics

    blank_code, blank_severity, required_ids = blank_rule(fields, quality_snapshot)
    groups, blanks = defaultdict(list), defaultdict(list)
    count = 0
    for row_id, values in rows:
        count += 1
        groups[key_hash(fields, values)].append(row_id)
        for field in active_fields(fields):
            if required_ids is not None and field["id"] not in required_ids:
                continue
            if not (values.get(field["id"]) or "").strip():
                blanks[field["id"]].append(row_id)
    diagnostics = list(extra)
    for ids in groups.values():
        if len(ids) > 1:
            diagnostics.append(
                diagnostic(
                    "duplicate_key",
                    "error",
                    ids,
                    [f["id"] for f in fields if f["is_key"]],
                    count=len(ids) - 1,
                )
            )
    diagnostics.extend(
        diagnostic(blank_code, blank_severity, ids, [field_id]) for field_id, ids in blanks.items()
    )
    errors = sum(d["count"] for d in diagnostics if d["severity"] == "error")
    warnings = sum(d["count"] for d in diagnostics if d["severity"] == "warning")
    return {
        "row_count": count,
        "error_count": errors,
        "warning_count": warnings,
        "is_valid": errors == 0,
    }, diagnostics
