"""Immutable evidence of agreed rules, not a business-rule editor or evaluator."""

from access.errors import AccessError

from .models import QualityRuleSnapshot
from .personal_schema import is_period, is_personal


def is_matriz_unica(fields):
    from .validation import KEY_NAMES

    return {f["source_name"] for f in fields if f["is_key"]} == set(KEY_NAMES["matriz_unica"])


BACKS_REQUIRED = {"Periodo", "Back_Office_BA", "Item"}


def is_backs(fields):
    return {f["source_name"] for f in fields if f["is_key"]} == {"Back_Office_BA"}


def uses_current_rules(fields):
    return is_matriz_unica(fields) or is_backs(fields)


def descriptor(fields, *, engine_version=None):
    from .validation import MAX_CELL, MAX_COLUMNS, MAX_ROWS

    if is_personal(fields):
        return {
            "engine_version": 3,
            "rules": [
                {
                    "code": "duplicate_dni",
                    "severity": "warning",
                    "normalization": "exact",
                    "field_ids": [f["id"] for f in fields if f["source_name"] == "DNI"],
                },
                {
                    "code": "duplicate_row",
                    "severity": "warning",
                    "normalization": "exact",
                    "scope": "active_fields",
                },
                {
                    "code": "period_mismatch",
                    "severity": "error",
                    "field_ids": [f["id"] for f in fields if is_period(f)],
                },
            ],
            "limits": {"max_rows": MAX_ROWS, "max_columns": MAX_COLUMNS, "max_cell": MAX_CELL},
        }
    if engine_version is None:
        engine_version = 2 if is_matriz_unica(fields) else 4 if is_backs(fields) else 1
    return {
        "engine_version": engine_version,
        "rules": [
            {
                "code": "duplicate_key",
                "severity": "error",
                "field_ids": [f["id"] for f in fields if f["is_key"]],
                "normalization": "NFC_trim",
                "case_sensitive": True,
            },
            {
                "code": "period_mismatch",
                "severity": "error",
                "field_ids": [f["id"] for f in fields if f["source_name"] == "Periodo"],
            },
            (
                {"code": "required_key_blank", "severity": "error", "scope": "key_fields"}
                if engine_version == 2
                else {
                    "code": "required_field_blank",
                    "severity": "error",
                    "required_names": sorted(BACKS_REQUIRED),
                    "field_ids": [
                        f["id"]
                        for f in fields
                        if not f["retired"] and f["source_name"] in BACKS_REQUIRED
                    ],
                }
                if engine_version == 4
                else {"code": "blank_value", "severity": "warning", "scope": "active_fields"}
            ),
        ],
        "limits": {"max_rows": MAX_ROWS, "max_columns": MAX_COLUMNS, "max_cell": MAX_CELL},
    }


def current_snapshot(master, fields):
    from .validation import fingerprint

    rules = descriptor(fields)
    item, _ = QualityRuleSnapshot.objects.get_or_create(
        master=master,
        fingerprint=fingerprint(rules),
        defaults={"engine_version": rules["engine_version"], "rules": rules},
    )
    return item


def require_supported(snapshot, fields):
    if snapshot is None:
        return  # Legacy provenance stays unknown; never backfill it as validated now.
    from .validation import fingerprint

    expected = descriptor(fields, engine_version=snapshot.engine_version)
    if (
        snapshot.engine_version not in (1, 2, 3, 4)
        or (snapshot.engine_version == 3) != is_personal(fields)
        or snapshot.engine_version == 2
        and not is_matriz_unica(fields)
        or snapshot.engine_version == 4
        and not is_backs(fields)
        or snapshot.rules != expected
        or snapshot.fingerprint != fingerprint(expected)
    ):
        raise AccessError("conflict", 409, "La versión de reglas no está soportada.")


def blank_rule(fields, snapshot=None):
    require_supported(snapshot, fields)
    if is_backs(fields) and (snapshot is None or snapshot.engine_version == 4):
        active = [f for f in fields if not f["retired"]]
        if not BACKS_REQUIRED.issubset(f["source_name"] for f in active):
            raise AccessError(
                "validation_error",
                400,
                "La plantilla de Backs Agrupados debe incluir Periodo, Back_Office_BA e Item.",
            )
        return (
            "required_field_blank",
            "error",
            {f["id"] for f in active if f["source_name"] in BACKS_REQUIRED},
        )
    current = is_matriz_unica(fields) and (snapshot is None or snapshot.engine_version == 2)
    return (
        ("required_key_blank", "error", {f["id"] for f in fields if f["is_key"]})
        if current
        else ("blank_value", "warning", None)
    )


def adopt_current(draft):
    """Mutable MU/Backs work adopts current rules; immutable provenance is never rewritten."""
    if draft.status != "draft" or not uses_current_rules(draft.schema.fields):
        return False
    require_supported(draft.quality_snapshot, draft.schema.fields)
    snapshot = current_snapshot(draft.master, draft.schema.fields)
    if draft.quality_snapshot_id == snapshot.pk:
        return False
    draft.quality_snapshot = snapshot
    draft.validated_revision = None
    return True
