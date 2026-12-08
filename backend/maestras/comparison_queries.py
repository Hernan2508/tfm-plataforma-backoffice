"""Read-only, revision-pinned comparison without retaining both raw datasets."""

import json
import unicodedata

from django.db import transaction

from access.errors import AccessError
from access.validation import identifier, page_number

from .authorization import master_access
from .field_metadata import project_fields
from .models import Draft, Version
from .personal_schema import is_period, is_personal
from .validation import (
    MAX_CELL,
    MAX_COLUMNS,
    MAX_ROWS,
    active_fields,
    expected_revision,
    fingerprint,
)

MAX_RESPONSE_BYTES = 2 * 1024 * 1024
MAX_INDEX_BYTES = 32 * 1024 * 1024
MAX_PAGE_VALUES_BYTES = 32 * 1024 * 1024


def invalid_state(message):
    raise AccessError("conflict", 409, message)


def request_options(values):
    result = {}
    for side in ("before", "after"):
        kind = values.get(side + "_type")
        if kind not in ("version", "draft"):
            raise AccessError(
                "validation_error",
                400,
                "Sólo se comparan versiones y borradores validados; fuentes y staging no están incluidos.",
            )
        revision = values.get(side + "_revision")
        if kind == "draft":
            try:
                revision = int(revision)
            except (TypeError, ValueError):
                raise AccessError("validation_error") from None
            if revision < 0:
                raise AccessError("validation_error")
        elif revision is not None:
            raise AccessError("validation_error", 400, "La versión publicada no necesita revisión.")
        result[side] = {
            "type": kind,
            "id": identifier(values.get(side + "_id")),
            "revision": revision,
        }
    try:
        result["page"], result["page_size"] = (
            page_number(values.get("page", "1")),
            int(values.get("page_size", "25")),
        )
    except (TypeError, ValueError):
        raise AccessError("validation_error") from None
    result["change"] = values.get("change", "all")
    if (
        result["page"] < 1
        or not 1 <= result["page_size"] <= 100
        or result["change"] not in ("all", "added", "modified", "removed")
    ):
        raise AccessError("validation_error")
    return result


def documents(master, options):
    # Only draft rows are locked; do not lock actor/master and prevent grant revocation.
    draft_ids = {
        options[side]["id"] for side in ("before", "after") if options[side]["type"] == "draft"
    }
    drafts = {
        value.pk: value
        for value in Draft.objects.filter(master=master, pk__in=draft_ids)
        .exclude(status="discarded")
        .select_related("schema")
        .order_by("pk")
        .select_for_update(of=("self",))
    }
    result = {}
    for side in ("before", "after"):
        request = options[side]
        value = (
            drafts.get(request["id"])
            if request["type"] == "draft"
            else Version.objects.select_related("schema")
            .filter(master=master, pk=request["id"])
            .first()
        )
        if value is None:
            raise AccessError("not_found", 404)
        if request["type"] == "draft":
            expected_revision(value.revision, request["revision"])
            if value.validated_revision != value.revision or not value.validation_summary.get(
                "is_valid"
            ):
                invalid_state("Valida la revisión vigente del borrador antes de comparar.")
        elif not value.validation_summary.get("is_valid"):
            invalid_state("La versión no acredita una validación compatible.")
        if value.schema.master_id != master.pk:
            invalid_state("La estructura no pertenece a la maestra.")
        result[side] = value
    return result


def comparison_fields(values):
    left, right = (active_fields(values[side].schema.fields) for side in ("before", "after"))

    def definition(fields):
        return {
            field["id"]: (field["type"], field["is_key"], field["source_name"]) for field in fields
        }

    if (
        not left
        or len(left) > MAX_COLUMNS
        or len(right) > MAX_COLUMNS
        or len(definition(left)) != len(left)
        or len(definition(right)) != len(right)
        or any(field["type"] != "string" for field in (*left, *right))
        or definition(left) != definition(right)
    ):
        invalid_state("Las estructuras activas no son compatibles para esta comparación.")
    keys = sorted(field["id"] for field in left if field["is_key"])
    ignored = sorted(field["id"] for field in left if is_period(field))
    if (not keys and not is_personal(left)) or set(keys) & set(ignored):
        invalid_state("La clave de negocio no es compatible para comparar.")
    fields = sorted(field["id"] for field in left if field["id"] not in ignored)
    return right, keys, fields, ignored


def scan(value, keys, fields, ignored, budget):
    result = {}
    for count, (pk, row_id, cells) in enumerate(
        value.rows.order_by("pk").values_list("pk", "row_id", "values").iterator(chunk_size=32),
        start=1,
    ):
        if count > MAX_ROWS:
            raise AccessError(
                "validation_error", 413, "El conjunto excede el límite de comparación."
            )
        for field in (*fields, *ignored):
            text = cells.get(field)
            if text is not None and (not isinstance(text, str) or len(text) > MAX_CELL):
                invalid_state("Hay valores no compatibles con la comparación de texto.")
        if any(cells.get(field) != value.period.replace("-", "") for field in ignored):
            invalid_state("Hay periodos de fila incompatibles con el documento.")
        key = (
            tuple(unicodedata.normalize("NFC", cells.get(field) or "").strip() for field in keys)
            if keys
            else (str(row_id),)
        )
        if key in result:
            invalid_state("Hay claves de negocio duplicadas; no se puede comparar sin ambigüedad.")
        budget[0] += len(json.dumps(key, ensure_ascii=False).encode("utf-8")) + 128
        if budget[0] > MAX_INDEX_BYTES:
            raise AccessError(
                "validation_error", 413, "Las claves exceden el límite de comparación."
            )
        result[key] = (pk, row_id, fingerprint([cells.get(field) for field in fields]))
    return result


def differences(left, right, change):
    summary = {"added": 0, "modified": 0, "removed": 0, "unchanged": 0}
    rows = []
    for key in sorted(left.keys() | right.keys()):
        before, after = left.get(key), right.get(key)
        kind = (
            "added"
            if before is None
            else "removed"
            if after is None
            else "unchanged"
            if before[2] == after[2]
            else "modified"
        )
        summary[kind] += 1
        if kind != "unchanged" and change in ("all", kind):
            rows.append((key, kind, before, after))
    return summary, rows


def page_cells(value, ids, fields, budget):
    result = {}
    for pk, cells in (
        value.rows.filter(pk__in=ids).values_list("pk", "values").iterator(chunk_size=1)
    ):
        selected = {field: cells.get(field) for field in fields}
        budget[0] += len(json.dumps(selected, ensure_ascii=False).encode("utf-8"))
        if budget[0] > MAX_PAGE_VALUES_BYTES:
            raise AccessError(
                "validation_error",
                413,
                "Reduce el tamaño de página; los valores exceden el límite de procesamiento.",
            )
        result[pk] = selected
    return result


@transaction.atomic
def compare(context, master_id, options):
    _, master = master_access(context, master_id)
    values = documents(master, options)
    fields, keys, compared, ignored = comparison_fields(values)
    budget = [0]
    left = scan(values["before"], keys, compared, ignored, budget)
    right = scan(values["after"], keys, compared, ignored, budget)
    summary, changes = differences(left, right, options["change"])
    start = (options["page"] - 1) * options["page_size"]
    selected = changes[start : start + options["page_size"]]
    page_budget = [0]
    old = page_cells(
        values["before"], [row[2][0] for row in selected if row[2]], compared, page_budget
    )
    new = page_cells(
        values["after"], [row[3][0] for row in selected if row[3]], compared, page_budget
    )
    results = []
    for key, kind, before, after in selected:
        a = old[before[0]] if before else {}
        b = new[after[0]] if after else {}
        results.append(
            {
                "key_hash": fingerprint(key),
                "key_values": {field: (b if after is not None else a).get(field) for field in keys},
                "before_row_id": str(before[1]) if before else None,
                "after_row_id": str(after[1]) if after else None,
                "change": kind,
                "changes": [
                    {"field_id": field, "before": a.get(field), "after": b.get(field)}
                    for field in compared
                    if before is None or after is None or a.get(field) != b.get(field)
                ],
            }
        )
    for side in ("before", "after"):
        request = options[side]
        if request["type"] == "draft":
            current = Draft.objects.get(pk=request["id"], master=master)
            expected_revision(current.revision, request["revision"])
            if (
                current.schema_id != values[side].schema_id
                or current.validated_revision != current.revision
                or not current.validation_summary.get("is_valid")
            ):
                invalid_state("El borrador cambió; actualiza antes de comparar.")
    master_access(context, master_id)
    return {
        "before": metadata(options["before"], values["before"]),
        "after": metadata(options["after"], values["after"]),
        "fields": project_fields(fields),
        "ignored_field_ids": ignored,
        "summary": summary,
        "count": len(changes),
        "results": results,
    }


def metadata(selection, value):
    return {
        "type": selection["type"],
        "id": str(value.pk),
        "revision": value.revision if selection["type"] == "draft" else None,
        "schema_id": str(value.schema_id),
        "period": value.period,
    }
