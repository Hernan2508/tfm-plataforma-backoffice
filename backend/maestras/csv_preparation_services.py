"""Validate uploads without drafts, then atomically prepare reviewable work."""

from hashlib import sha256

from django.db import transaction

from access.audit import audited_operation, event
from access.authorization import require
from access.errors import AccessError
from access.validation import identifier
from operations.public import previous_receipt, record_receipt

from .authorization import master_access
from .csv_preparation_rules import inspect_csv, rejection
from .draft_services import create_draft, save_content
from .events import record_event
from .models import Draft, ImportPreview, ImportRow
from .quality_rules import require_supported
from .validation import expected_revision, fingerprint, period_value

OPERATION = "prepareMasterCsvImport"


def authorized_target(context, master_id, data):
    actor, master = master_access(context, master_id, "masters.import", write=True)
    require(actor, "masters.edit", master.scope_id, master.pk, hidden=True)
    if master.initial_schema_id is None:
        raise AccessError("conflict", 409, "La maestra requiere un esquema inicial.")
    draft = None
    if data.get("draft_id"):
        draft = (
            Draft.objects.select_for_update(of=("self",))
            .select_related("schema", "quality_snapshot")
            .filter(pk=data["draft_id"], master=master, created_by=actor)
            .first()
        )
        if draft is None:
            raise AccessError("not_found", 404)
        reusable(draft, master, data["period"])
    return actor, master, draft


def reusable(draft, master, period):
    if (
        draft.status != "draft"
        or draft.period != period
        or draft.schema_id != master.initial_schema_id
        or draft.source_id is not None
        or draft.base_version_id is not None
        or draft.rows.exists()
    ):
        raise AccessError(
            "conflict", 409, "Sólo puedes reutilizar tu borrador vacío del mismo periodo."
        )
    require_supported(draft.quality_snapshot, draft.schema.fields)


def replay(actor, master, data, payload):
    previous = previous_receipt(actor.pk, OPERATION, data["request_id"], payload)
    if previous is None:
        return None
    preview = (
        ImportPreview.objects.select_related(
            "draft", "schema", "draft__schema", "draft__quality_snapshot"
        )
        .filter(
            pk=previous["import_id"],
            draft_id=previous["draft_id"],
            draft__master=master,
            created_by=actor,
        )
        .first()
    )
    if preview is None or preview.draft.created_by_id != actor.pk:
        raise AccessError("not_found", 404)
    reusable(preview.draft, master, data["period"])
    if preview.status != "preview" or preview.draft_revision != preview.draft.revision:
        raise AccessError("conflict", 409, "La preparación cambió; vuelve a revisar el borrador.")
    return {
        "status": "ready",
        "master_revision": master.revision,
        "draft": preview.draft,
        "import": preview,
    }


def check_revisions(master, draft, data):
    expected_revision(master.revision, data["expected_revision"])
    if draft is not None:
        expected_revision(draft.revision, data["expected_draft_revision"])


@audited_operation("master.csv.prepare")
def prepare_csv(context, master_id, data, *, content):
    identifier(data["request_id"])
    payload = {**data, "master_id": str(master_id), "content_sha256": sha256(content).hexdigest()}
    with transaction.atomic():
        actor, master, draft = authorized_target(context, master_id, data)
        period_value(data["period"], master.kind)
        previous = replay(actor, master, data, payload)
        if previous:
            return previous
        check_revisions(master, draft, data)
        schema = master.initial_schema
        schema_hash = fingerprint(schema.fields)
    # Parsing and validation perform no writes and do not hold database locks.
    rows, summary, diagnostics = inspect_csv(content, schema.fields, data["period"])
    with transaction.atomic():
        actor, master, draft = authorized_target(context, master_id, data)
        period_value(data["period"], master.kind)
        previous = replay(actor, master, data, payload)
        if previous:
            return previous
        check_revisions(master, draft, data)
        if (
            master.initial_schema_id != schema.pk
            or fingerprint(master.initial_schema.fields) != schema_hash
        ):
            raise AccessError("conflict", 409, "La plantilla cambió; descarga la versión actual.")
        if not summary["is_valid"]:
            event(
                context.audit(actor),
                "master.csv.prepare",
                outcome="validation_error",
                scope_id=master.scope_id,
            )
            return rejection(summary, diagnostics, rows, schema.fields)
        if draft is None:
            draft = create_draft(context, master_id, data)
            master.refresh_from_db(fields=["revision"])
        else:
            # A successful replacement invalidates earlier previews without deleting history.
            save_content(draft, actor)
        preview = ImportPreview.objects.create(
            draft=draft,
            schema=draft.schema,
            draft_revision=draft.revision,
            quality_snapshot=draft.quality_snapshot,
            created_by=actor,
            summary=summary,
            diagnostics=diagnostics,
        )
        for row in rows:
            row.preview = preview
        ImportRow.objects.bulk_create(rows, batch_size=500)
        record_event(context, actor, master, "master.import.create", draft=draft, preview=preview)
        record_receipt(
            actor.pk,
            OPERATION,
            data["request_id"],
            payload,
            {"draft_id": str(draft.pk), "import_id": str(preview.pk)},
        )
        return {
            "status": "ready",
            "master_revision": master.revision,
            "draft": draft,
            "import": preview,
        }
