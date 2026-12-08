"""Revision-bound registered dependency inspection and publication guard."""

import hashlib
import json

from access.errors import AccessError

from .authorization import draft_access
from .models import FieldDependency
from .validation import active_fields, expected_revision


def dependency_pairs(master):
    return (
        FieldDependency.objects.filter(master=master, active=True)
        .values("field_id", "consumer_code")
        .distinct()
        .order_by("field_id", "consumer_code")
    )


def dependency_state(pairs):
    digest = hashlib.sha256()
    for pair in pairs.iterator(chunk_size=500):
        digest.update(
            json.dumps(
                [str(pair["field_id"]), pair["consumer_code"]],
                ensure_ascii=False,
                separators=(",", ":"),
            ).encode("utf-8")
            + b"\0"
        )
    return digest.digest()


def draft_impact(context, master_id, draft_id, revision, page, size):
    if type(page) is not int or page < 1 or type(size) is not int or not 1 <= size <= 100:
        raise AccessError("validation_error")
    _, master, draft = draft_access(context, master_id, draft_id, "masters.structure")
    expected_revision(draft.revision, revision)
    initial = (draft.revision, draft.schema_id, draft.status)
    pairs = dependency_pairs(master)
    initial_dependencies = dependency_state(pairs)
    fields = {field["id"]: field for field in draft.schema.fields}
    active = {field["id"] for field in active_fields(draft.schema.fields)}
    total = pairs.count()
    result = {
        "master_id": str(master.pk),
        "draft_id": str(draft.pk),
        "revision": draft.revision,
        "coverage": "registered_only",
        "consumer_count": pairs.order_by().values("consumer_code").distinct().count(),
        "dependency_count": total,
        "incompatible_count": pairs.exclude(field_id__in=active).count(),
        "count": total,
        "results": [
            {
                "field_id": str(pair["field_id"]),
                "field_label": fields.get(str(pair["field_id"]), {}).get("label"),
                "consumer_code": pair["consumer_code"],
                "compatible": str(pair["field_id"]) in active,
            }
            for pair in pairs[(page - 1) * size : page * size]
        ],
    }
    _, current_master, current = draft_access(context, master_id, draft_id, "masters.structure")
    if initial != (
        current.revision,
        current.schema_id,
        current.status,
    ) or initial_dependencies != dependency_state(dependency_pairs(current_master)):
        raise AccessError(
            "conflict", 409, "El borrador o las dependencias cambiaron; vuelve a consultar."
        )
    return result


def require_publication_compatibility(master, fields):
    active = {field["id"] for field in active_fields(fields)}
    # The caller holds the master lock. Lock inactive registrations too, preventing activation mid-publish.
    for field_id, enabled in (
        FieldDependency.objects.select_for_update()
        .filter(master=master)
        .order_by("pk")
        .values_list("field_id", "active")
    ):
        if enabled and str(field_id) not in active:
            raise AccessError(
                "conflict", 409, "Hay consumidores registrados incompatibles con la estructura."
            )
