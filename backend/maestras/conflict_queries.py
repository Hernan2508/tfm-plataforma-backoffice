"""Revision-coherent read-only conflict inspection; client base is not history."""

import json

from django.db import connection, transaction

from access.errors import AccessError
from access.validation import identifier

from .authorization import master_access
from .batch_rules import MAX_BATCH_BYTES, MAX_BATCH_ROWS
from .models import Draft, ImportPreview
from .personal_schema import is_period
from .row_projection import schema


@transaction.atomic
def preview(context, master_id, data):
    ref = data["context"]
    with connection.cursor() as cursor:
        cursor.execute("SET LOCAL lock_timeout = '1000ms'")
        cursor.execute("SET LOCAL statement_timeout = '2000ms'")
    actor, master = master_access(
        context,
        master_id,
        "masters.import" if ref["kind"] == "import" else "masters.read",
        write=True,
    )
    draft = (
        Draft.objects.select_for_update()
        .exclude(status="discarded")
        .select_related("schema")
        .filter(pk=identifier(ref["draft_id"]), master=master)
        .first()
    )
    if draft is None:
        raise AccessError("not_found", 404)
    target = draft
    if ref["kind"] == "import":
        target = (
            ImportPreview.objects.select_for_update()
            .exclude(status="discarded")
            .select_related("schema")
            .filter(pk=identifier(ref["import_id"]), draft=draft)
            .first()
        )
        if target is None:
            raise AccessError("not_found", 404)
    # This is a read contrast, not a write: stale/confirmed contexts remain inspectable.
    changes = data["changes"]
    if not 1 <= len(changes) <= MAX_BATCH_ROWS or len(
        {identifier(r["row_id"]) for r in changes}
    ) != len(changes):
        raise AccessError("validation_error")
    fields = {f["id"]: f for f in target.schema.fields}
    ids = [identifier(r["row_id"]) for r in changes]
    query = target.rows.filter(row_id__in=ids)
    if ref["kind"] == "import":
        query = query.filter(retired=False)
    rows = {str(r.row_id): r for r in query}
    result = []
    for change in changes:
        if len({identifier(c["field_id"]) for c in change["cells"]}) != len(change["cells"]):
            raise AccessError("validation_error")
        row = rows.get(str(identifier(change["row_id"])))
        state = (
            ("new_id_collision" if row else "new")
            if change["action"] == "create"
            else ("present" if row else "deleted")
        )
        cells = []
        for cell in change["cells"]:
            field = fields.get(str(identifier(cell["field_id"])))
            status = (
                "missing"
                if field is None
                else "retired"
                if field["retired"]
                else "protected"
                if is_period(field)
                else "active"
            )
            cells.append(
                {
                    "field_id": cell["field_id"],
                    "field_state": status,
                    "base": cell["base"],
                    "current": row.values.get(str(identifier(cell["field_id"])))
                    if row and field
                    else None,
                    "proposed": cell["proposed"],
                }
            )
        result.append({"row_id": change["row_id"], "state": state, "cells": cells})
    response = {
        "context": ref,
        "current_revision": target.revision,
        "current_draft_revision": draft.revision,
        "schema": schema(target.schema),
        "base_source": "client_supplied_reference",
        "requested_rows": len(changes),
        "returned_rows": len(result),
        "rows": result,
    }
    if len(json.dumps(response, ensure_ascii=True).encode()) > MAX_BATCH_BYTES:
        raise AccessError("validation_error", 413)
    return response
