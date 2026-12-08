"""Read-only row queries and signed, bounded value pages; no stored query state."""

import json
from collections import Counter
from functools import cmp_to_key
from uuid import uuid5

from django.core import signing
from django.core.serializers.json import DjangoJSONEncoder
from django.db import transaction

from access.errors import AccessError

from . import row_projection as dto
from .read_query_context import decode_original, load_context, revalidate
from .read_query_database import database_facets, database_filter, ordered_rows
from .read_query_rules import compare_values, parse_query, selected, sort_source, value_key
from .row_filters import matches_source
from .validation import fingerprint

FACET_BYTES = 512 * 1024
CURSOR_SALT = "maestras.read.facets.v2"


def source_filter(records, fields, spec, master_id, *, exclude=None):
    legacy = {key: value for key, value in spec["legacy"].items() if key != exclude}
    result = []
    active = [field for field in fields if not field.get("retired", False)]
    for index, values in records:
        cells = [values.get(field["id"]) for field in fields if not field.get("retired", False)]
        if not matches_source(cells, active, legacy, spec["q"]):
            continue
        if all(
            field == exclude or selected(values.get(field), rule, master_id, field)
            for field, rule in spec["columns"].items()
        ):
            result.append((index, values))
    return result


def row_page(snapshot, spec):
    number, size = spec["page"], spec["page_size"]
    total = len(snapshot.records) if snapshot.kind == "source" else snapshot.records.count()
    if snapshot.kind == "source":
        records = source_filter(
            snapshot.records, snapshot.owner.schema.fields, spec, snapshot.master.pk
        )
        if "sort" in spec:
            order = spec["sort"]
            records = sort_source(records, order["field_id"], order["direction"], order["nulls"])
        count = len(records)
        results = [
            {
                "id": str(uuid5(snapshot.owner.pk, str(index))),
                "source_row_number": index,
                "values": values,
            }
            for index, values in records[(number - 1) * size : number * size]
        ]
    else:
        records = database_filter(snapshot.records, spec, snapshot.master.pk)
        count = records.count()
        offset = (number - 1) * size
        rows = (
            list(ordered_rows(records, spec, snapshot.kind)[offset : offset + size])
            if offset < count
            else []
        )
        serialize = dto.import_row if snapshot.kind == "import" else dto.row
        results = [serialize(row, snapshot.owner.schema.fields) for row in rows]
    result = {
        "context": snapshot.descriptor,
        "total_count": total,
        "count": count,
        "page": number,
        "page_size": size,
        "next_page": number + 1 if number * size < count else None,
        "previous_page": number - 1 if number > 1 else None,
        "results": results,
    }
    if snapshot.kind == "source":
        result.update(source_id=str(snapshot.owner.pk), schema=dto.schema(snapshot.owner.schema))
    return result


def cursor_binding(snapshot, spec):
    field = spec["field_id"]
    query = {
        **spec,
        "legacy": {k: v for k, v in spec["legacy"].items() if k != field},
        "columns": {k: v for k, v in spec["columns"].items() if k != field},
    }
    return fingerprint(
        {
            "actor": str(snapshot.actor.pk),
            "epoch": snapshot.actor.session_epoch,
            "master": str(snapshot.master.pk),
            "kind": snapshot.kind,
            "id": str(snapshot.owner.pk),
            "query": query,
        }
    )


def read_cursor(raw, binding, snapshot):
    if raw is None:
        return 0
    try:
        payload = signing.loads(raw, salt=CURSOR_SALT, max_age=900)
    except signing.SignatureExpired:
        raise AccessError(
            "conflict", 409, "La página de valores caducó; vuelve a consultar."
        ) from None
    except (signing.BadSignature, ValueError, UnicodeError, TypeError):
        raise AccessError("validation_error") from None
    if not isinstance(payload, dict) or payload.get("binding") != binding:
        raise AccessError("validation_error")
    if payload.get("snapshot") != snapshot:
        raise AccessError("conflict", 409, "El contexto de valores cambió; vuelve a consultar.")
    offset = payload.get("offset")
    if type(offset) is not int or offset < 0:
        raise AccessError("validation_error")
    return offset


def facet_page(snapshot, spec, cursor):
    binding = cursor_binding(snapshot, spec)
    offset = read_cursor(cursor, binding, snapshot.snapshot)
    field = spec["field_id"]
    if snapshot.kind == "source":
        records = source_filter(
            snapshot.records, snapshot.owner.schema.fields, spec, snapshot.master.pk, exclude=field
        )
        counts = Counter(
            values.get(field)
            for _, values in records
            if not spec["value_search"]
            or (values.get(field) is not None and spec["value_search"] in values[field])
        )
        values = sorted(
            counts,
            key=cmp_to_key(lambda a, b: compare_values(a, b, spec["direction"], spec["nulls"])),
        )
        matched, distinct = sum(counts.values()), len(counts)
        entries = [
            {"read_facet_value": value, "count": counts[value]}
            for value in values[offset : offset + 50]
        ]
    else:
        records = database_filter(snapshot.records, spec, snapshot.master.pk, exclude=field)
        matched, distinct, grouped = database_facets(records, spec)
        entries = list(grouped[offset : offset + 50])
    result = {
        "context": snapshot.descriptor,
        "field_id": field,
        "matched_row_count": matched,
        "distinct_count": distinct,
        "values": [],
        "next_cursor": None,
    }

    def next_cursor(position):
        return (
            signing.dumps(
                {"binding": binding, "snapshot": snapshot.snapshot, "offset": position},
                salt=CURSOR_SALT,
                compress=True,
            )
            if position < distinct
            else None
        )

    for entry in entries:
        value = {
            "key": value_key(snapshot.master.pk, field, entry["read_facet_value"]),
            "value": entry["read_facet_value"],
            "count": entry["count"],
        }
        candidate = {
            **result,
            "values": [*result["values"], value],
            "next_cursor": next_cursor(offset + len(result["values"]) + 1),
        }
        if len(json.dumps(candidate, cls=DjangoJSONEncoder).encode("utf-8")) > FACET_BYTES:
            if not result["values"]:
                raise AccessError(
                    "validation_error", 400, "El valor supera el presupuesto de respuesta."
                )
            break
        result = candidate
    return result


@transaction.atomic
def execute_read(context, master_id, kind, ids, data, *, facets=False):
    snapshot = load_context(context, master_id, kind, ids, data)
    spec = parse_query(data, snapshot.owner.schema.fields, kind, facets=facets)
    if kind == "source":
        decode_original(snapshot)
    result = facet_page(snapshot, spec, data.get("cursor")) if facets else row_page(snapshot, spec)
    revalidate(context, snapshot)
    return result
