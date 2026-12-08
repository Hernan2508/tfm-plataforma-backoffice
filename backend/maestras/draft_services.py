"""Transactional draft edits and copy-on-write immutable schemas."""

from copy import deepcopy
from uuid import uuid4

from django.db import transaction

from access import clock
from access.audit import audited_operation
from access.errors import AccessError
from access.resource_services import verify_current_password
from access.validation import bounded_text, identifier

from .authorization import draft_access, master_access
from .events import record_event
from .field_metadata import LIMITS, apply_metadata
from .models import (
    Draft,
    DraftRow,
    FieldDependency,
    SchemaSnapshot,
    SourceFile,
    Version,
)
from .personal_schema import is_period
from .quality_rules import adopt_current, current_snapshot, require_supported, uses_current_rules
from .validation import (
    MAX_COLUMNS,
    MAX_ROWS,
    diagnose,
    expected_revision,
    key_hash,
    period_value,
    row_values,
)


def refresh_validation(draft):
    draft.validation_summary, diagnostics = diagnose(
        draft.schema.fields,
        draft.rows.values_list("row_id", "values").iterator(),
        quality_snapshot=draft.quality_snapshot,
        period=draft.period,
    )
    return diagnostics


def stamp_update(draft, actor):
    draft.updated_at, draft.updated_by_id = clock.now(), actor.pk


def save_content(draft, actor, *, validation_summary=None):
    adopt_current(draft)
    draft.revision += 1
    draft.validated_revision = None
    if validation_summary is None:
        refresh_validation(draft)
    else:
        draft.validation_summary = validation_summary
    stamp_update(draft, actor)
    draft.save(
        update_fields=[
            "schema",
            "quality_snapshot",
            "revision",
            "validated_revision",
            "validation_summary",
            "updated_at",
            "updated_by",
        ]
    )


def assign_responsible(context, master_id, *, expected_revision: int, responsible_id):
    """Deprecated single-person facade; the active set is authoritative."""
    from .responsibility_services import update_single

    return update_single(context, master_id, expected_revision, responsible_id)


@audited_operation("master.draft.create")
@transaction.atomic
def create_draft(context, master_id, data):
    actor, master = master_access(context, master_id, "masters.edit", write=True)
    expected_revision(master.revision, data["expected_revision"])
    period = period_value(data["period"], master.kind)
    source_id, base_id = data.get("source_id"), data.get("base_version_id")
    if source_id and base_id:
        raise AccessError("validation_error")
    schema, base, source = master.initial_schema, None, None
    if source_id:
        source = SourceFile.objects.filter(
            pk=identifier(source_id), master=master, period=period, archived_at__isnull=True
        ).first()
        if source is None:
            raise AccessError("not_found", 404)
        schema = source.schema
    if base_id:
        base = (
            Version.objects.select_related("schema")
            .filter(pk=identifier(base_id), master=master, archived_at__isnull=True)
            .first()
        )
        if base is None:
            raise AccessError("not_found", 404)
        schema = base.schema
    if schema is None:
        raise AccessError("conflict", 409, "La maestra requiere un esquema inicial.")
    created_at = clock.now()
    if base:
        require_supported(base.quality_snapshot, schema.fields)
    quality_snapshot = (
        base.quality_snapshot
        if base and base.quality_snapshot_id and not uses_current_rules(schema.fields)
        else current_snapshot(master, schema.fields)
    )
    require_supported(quality_snapshot, schema.fields)
    draft = Draft.objects.create(
        master=master,
        period=period,
        schema=schema,
        created_by_id=actor.pk,
        created_at=created_at,
        updated_at=created_at,
        updated_by_id=actor.pk,
        source=source,
        base_version=base,
        quality_snapshot=quality_snapshot,
    )
    if base:
        records = []
        for row in base.rows.order_by("pk").iterator():
            values = dict(row.values)
            for field in schema.fields:
                if is_period(field):
                    values[field["id"]] = period.replace("-", "")
            records.append(
                DraftRow(
                    draft=draft,
                    row_id=row.row_id,
                    values=values,
                    key_hash=key_hash(schema.fields, values, row_id=row.row_id),
                )
            )
        DraftRow.objects.bulk_create(records, batch_size=500)
    refresh_validation(draft)
    draft.save(update_fields=["validation_summary"])
    master.revision += 1
    master.save(update_fields=["revision"])
    record_event(context, actor, master, "master.draft.create", draft=draft)
    return draft


@audited_operation("master.row.update")
@transaction.atomic
def change_row(context, master_id, draft_id, data, *, row_id=None, remove=False):
    actor, master, draft = draft_access(
        context, master_id, draft_id, "masters.edit", write=True, expected=data["expected_revision"]
    )
    row = None
    if row_id:
        row = draft.rows.filter(row_id=identifier(row_id)).first()
        if row is None:
            raise AccessError("not_found", 404)
    if remove:
        if row is None:
            raise AccessError("not_found", 404)
        row.delete()
    else:
        if row is None and draft.rows.count() >= MAX_ROWS:
            raise AccessError("validation_error", 400, "Máximo de filas alcanzado.")
        values = row_values(
            draft.schema.fields, data["values"], draft.period, base=row.values if row else None
        )
        new_row_id = row.row_id if row else uuid4()
        digest = key_hash(draft.schema.fields, values, row_id=new_row_id)
        existing = draft.rows.filter(key_hash=digest)
        if row:
            existing = existing.exclude(pk=row.pk)
        if existing.exists():
            raise AccessError("conflict", 409, "La clave de negocio está repetida.")
        if row is None:
            row = DraftRow.objects.create(
                draft=draft, row_id=new_row_id, values=values, key_hash=digest
            )
        else:
            row.values, row.key_hash = values, digest
            row.save(update_fields=["values", "key_hash"])
    save_content(draft, actor)
    record_event(
        context, actor, master, "master.row.remove" if remove else "master.row.update", draft=draft
    )
    return draft, None if remove else row


@audited_operation("master.structure.update")
@transaction.atomic
def change_field(context, master_id, draft_id, data, *, field_id=None):
    actor, master, draft = draft_access(
        context,
        master_id,
        draft_id,
        "masters.structure",
        write=True,
        expected=data["expected_revision"],
    )
    verify_current_password(actor, data["current_password"])
    fields = deepcopy(draft.schema.fields)
    if field_id is None:
        if set(data) != {"expected_revision", "current_password", "field"}:
            raise AccessError("validation_error")
        supplied = data["field"]
        required = {"label", "source_name", "type", "is_key"}
        if (
            not isinstance(supplied, dict)
            or not required <= supplied.keys()
            or supplied.keys() - required - LIMITS.keys()
        ):
            raise AccessError("validation_error")
        if (
            len(fields) >= MAX_COLUMNS
            or supplied["type"] != "string"
            or supplied["is_key"] is not False
        ):
            raise AccessError("validation_error")
        name = bounded_text(supplied["source_name"], 150)
        if any(f["source_name"] == name for f in fields):
            raise AccessError("conflict", 409)
        fields.append(
            {
                "id": str(uuid4()),
                "label": bounded_text(supplied["label"], 150),
                "source_name": name,
                "type": "string",
                "is_key": False,
                "retired": False,
            }
        )
        apply_metadata(fields[-1], supplied)
    else:
        field = next((f for f in fields if f["id"] == str(identifier(field_id))), None)
        if field is None:
            raise AccessError("not_found", 404)
        changes = {"label", "retired", *LIMITS}
        if not changes & data.keys() or data.keys() - changes - {
            "expected_revision",
            "current_password",
        }:
            raise AccessError("validation_error")
        apply_metadata(field, data)
        if "label" in data:
            field["label"] = bounded_text(data["label"], 150)
        if "retired" in data:
            if data["retired"] is not True:
                raise AccessError("validation_error")
            if (
                field["is_key"]
                or is_period(field)
                or FieldDependency.objects.filter(
                    master=master, field_id=field["id"], active=True
                ).exists()
            ):
                raise AccessError("conflict", 409, "El campo tiene dependencias activas.")
            field["retired"] = True
    draft.schema = SchemaSnapshot.objects.create(master=master, fields=fields)
    save_content(draft, actor)
    record_event(context, actor, master, "master.structure.update", draft=draft)
    return draft


@audited_operation("master.draft.validate")
@transaction.atomic
def validate_draft(context, master_id, draft_id, data):
    actor, master, draft = draft_access(
        context, master_id, draft_id, "masters.edit", write=True, expected=data["expected_revision"]
    )
    previous = (draft.validated_revision, draft.validation_summary)
    if adopt_current(draft):
        draft.revision += 1
    diagnostics = refresh_validation(draft)
    draft.validated_revision = draft.revision
    changed = previous != (draft.validated_revision, draft.validation_summary)
    if changed:
        stamp_update(draft, actor)
    draft.save(
        update_fields=[
            "quality_snapshot",
            "revision",
            "validation_summary",
            "validated_revision",
            *(["updated_at", "updated_by"] if changed else []),
        ]
    )
    record_event(context, actor, master, "master.draft.validate", draft=draft)
    return draft, diagnostics
