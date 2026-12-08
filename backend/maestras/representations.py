"""Explicit contract projections; private provenance never leaves the server."""

from access.queries import user_identities, user_summary

from .authorization import can_view_activity
from .observation_summary import present_observation_summary
from .row_projection import import_row as import_row
from .row_projection import row as row
from .row_projection import schema as schema


def identity(user_id, identities=None):
    value = (
        (identities.get(user_id) if identities is not None else user_summary(user_id))
        if user_id
        else None
    )
    return {"id": str(value["id"]), "display_name": value["display_name"]} if value else None


def master_detail(master, catalog, *, actor_id=None):
    ids = list(
        master.responsibility_designations.filter(ended_at__isnull=True)
        .order_by("assigned_at", "pk")
        .values_list("responsible_id", flat=True)
    )
    identities = user_identities(ids)
    value = dict(catalog)
    value.update(
        kind=master.kind,
        period_granularity="day" if master.kind == "personal" else "month",
        synthetic=master.synthetic,
        revision=master.revision,
        responsible=identity(master.responsible_id, identities),
        responsibles=[identity(pk, identities) for pk in ids],
        can_view_activity="masters.read" in catalog["capabilities"]
        and can_view_activity(actor_id, master.scope_id),
    )
    value["available_operations"] = list(value["capabilities"])
    if actor_id not in ids:
        value["available_operations"] = [
            c for c in value["available_operations"] if c != "masters.publish"
        ]
    return value


def responsibility(master):
    return {
        "master_id": str(master.pk),
        "revision": master.revision,
        "responsible": identity(master.responsible_id),
    }


def draft(value, *, detail=False, identities=None):
    result = {
        "id": str(value.pk),
        "master_id": str(value.master_id),
        "period": value.period,
        "schema_id": str(value.schema_id),
        "revision": value.revision,
        "validated_revision": value.validated_revision,
        "status": value.status,
        "validation_summary": value.validation_summary,
        "created_by": identity(value.created_by_id, identities),
        "created_at": value.created_at.isoformat(),
        "updated_by": identity(value.updated_by_id, identities),
        "updated_at": value.updated_at.isoformat() if value.updated_at else None,
        "source_id": str(value.source_id) if value.source_id else None,
        "base_version_id": str(value.base_version_id) if value.base_version_id else None,
    }
    if detail:
        result["schema"] = schema(value.schema)
    return result


def version(value, *, detail=False, identities=None):
    result = {
        "id": str(value.pk),
        "master_id": str(value.master_id),
        "period": value.period,
        "schema_id": str(value.schema_id),
        "version_number": value.version_number,
        "source_draft_id": str(value.source_draft_id),
        "source_revision": value.source_revision,
        "row_count": value.row_count,
        "published_at": value.published_at.isoformat(),
        "archived_at": value.archived_at.isoformat() if value.archived_at else None,
        "published_by": identity(value.published_by_id, identities),
        "reason": value.reason,
        "validation_summary": value.validation_summary,
    }
    if detail:
        result["schema"] = schema(value.schema)
    return result


def preview(value):
    return {
        "id": str(value.pk),
        "source_id": str(value.source_id) if value.source_id else None,
        "revision": value.revision,
        "status": value.status,
        **{key: value.summary[key] for key in ("row_count", "error_count", "warning_count")},
        "can_confirm": value.status == "preview"
        and (not value.source_id or value.source.archived_at is None)
        and value.summary["is_valid"]
        and value.summary["row_count"] > 0
        and value.draft_revision == value.draft.revision
        and value.draft.status == "draft",
        "draft_id": str(value.draft_id),
        "draft_revision": value.draft_revision,
        "schema_id": str(value.schema_id),
        "mode": value.mode,
        "diagnostics": value.diagnostics,
        "observation_summary": present_observation_summary(value.summary),
        "schema": schema(value.schema),
    }


def source(value, *, identities=None):
    return {
        "id": str(value.pk),
        "master_id": str(value.master_id),
        "name": value.name,
        "period": value.period,
        "original_period": value.original_period,
        "archived_at": value.archived_at.isoformat() if value.archived_at else None,
        "sha256": value.sha256,
        "format": value.format,
        "status": value.status,
        "row_count": value.row_count,
        "period_override": value.period_override,
        "registered_by": identity(value.registered_by_id, identities),
        "registered_at": value.registered_at.isoformat() if value.registered_at else None,
        "diagnostics": value.diagnostics,
        "schema_id": str(value.schema_id),
    }


def metadata_identities(values):
    return user_identities(
        {
            getattr(value, field, None)
            for value in values
            for field in ("created_by_id", "updated_by_id", "registered_by_id", "published_by_id")
        }
        - {None}
    )
