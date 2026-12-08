"""Atomic changed-row commits with final-state validation and durable replay."""

from django.db import IntegrityError, transaction
from django.db.models import Max

from access.audit import audited_operation
from access.authorization import require
from access.errors import AccessError

from .authorization import draft_access, import_access
from .batch_rules import batch_request, receipt_result
from .draft_services import save_content
from .events import record_event
from .import_services import refresh_preview
from .models import DraftRow, ImportRow, RowBatchReceipt
from .observation_summary import validation_counts
from .quality_rules import adopt_current
from .validation import MAX_ROWS, diagnose, expected_revision, fingerprint, key_hash, row_values


def changed_rows(target, changes, fields, period, *, staging=False):
    records = target.rows.only(
        "id", "row_id", "values", "key_hash", *(["retired"] if staging else [])
    )
    if staging:
        requested = [pk for name in ("updates", "creates") for pk, _ in changes[name]]
        records = records.filter(row_id__in=requested)
    existing = {row.row_id: row for row in records}
    if any(
        pk not in existing or getattr(existing[pk], "retired", False)
        for pk, _ in changes["updates"]
    ):
        raise AccessError("not_found", 404)
    if any(pk in existing for pk, _ in changes["creates"]):
        raise AccessError("conflict", 409, "Una fila nueva ya existe.")
    count = target.rows.count() if staging else len(existing)
    if count + len(changes["creates"]) > MAX_ROWS:
        raise AccessError("validation_error", 400, "Máximo de filas alcanzado.")
    updates = []
    for pk, values in changes["updates"]:
        row = existing[pk]
        row.values = row_values(fields, values, period, base=row.values)
        row.key_hash = key_hash(fields, row.values, row_id=row.row_id)
        updates.append(row)
    creates = []
    for pk, values in changes["creates"]:
        values = row_values(fields, values, period)
        creates.append(
            {"row_id": pk, "values": values, "key_hash": key_hash(fields, values, row_id=pk)}
        )
    return existing, updates, creates


def complete(context, actor, master, draft, preview, request_id, digest, result, action):
    try:
        with transaction.atomic():
            RowBatchReceipt.objects.create(
                request_id=request_id,
                actor=actor,
                draft=draft,
                preview=preview,
                fingerprint=digest,
                result=result,
            )
    except IntegrityError:
        raise AccessError("conflict", 409, "La solicitud ya se utilizó.") from None
    record_event(
        context,
        actor,
        master,
        action,
        draft=draft,
        preview=preview,
        details={
            "request_id": str(request_id),
            "draft_id": str(draft.pk),
            "import_id": str(preview.pk) if preview else None,
            "updated_ids": result["updated_ids"],
            "created_ids": result["created_ids"],
        },
    )
    return result


@audited_operation("master.rows.batch")
@transaction.atomic
def batch_draft(context, master_id, draft_id, data):
    request_id, changes = batch_request(data)
    # Acquire the same actor/master serialization locks as legacy mutations, but
    # check receipts before current revision/state so a committed retry is safe.
    actor, master, draft = draft_access(context, master_id, draft_id, "masters.edit")
    from .authorization import master_access

    actor, master = master_access(context, master_id, "masters.edit", write=True)
    draft = type(draft).objects.select_for_update().select_related("schema").get(pk=draft.pk)
    digest, replayed = receipt_result(actor, draft, None, request_id, data)
    if replayed is not None:
        return replayed
    if draft.status != "draft":
        raise AccessError("conflict", 409, "La versión publicada es inmutable.")
    expected_revision(draft.revision, data["expected_revision"])
    adopt_current(draft)
    existing, updates, creates = changed_rows(draft, changes, draft.schema.fields, draft.period)
    summary, _ = diagnose(
        draft.schema.fields,
        [(pk, row.values) for pk, row in existing.items()]
        + [(row["row_id"], row["values"]) for row in creates],
        quality_snapshot=draft.quality_snapshot,
        period=draft.period,
    )
    if not summary["is_valid"]:
        raise AccessError(
            "validation_error",
            400,
            "El lote contiene claves incompletas o repetidas; corrige las claves antes de guardar.",
        )
    final_hashes = {row.pk: row.key_hash for row in updates}
    occupied = {row.key_hash for row in existing.values()} | {row["key_hash"] for row in creates}
    for row in updates:
        temporary = fingerprint(
            {"request": str(request_id), "row": str(row.row_id), "temporary": True}
        )
        if temporary in occupied:
            raise AccessError("conflict", 409)
        occupied.add(temporary)
        row.key_hash = temporary
    if draft.rows.filter(key_hash__in=[row.key_hash for row in updates]).exists():
        raise AccessError("conflict", 409)
    DraftRow.objects.bulk_update(updates, ["key_hash"], batch_size=500)
    for row in updates:
        row.key_hash = final_hashes[row.pk]
    DraftRow.objects.bulk_update(updates, ["values", "key_hash"], batch_size=500)
    DraftRow.objects.bulk_create([DraftRow(draft=draft, **row) for row in creates], batch_size=500)
    save_content(draft, actor, validation_summary=summary)
    result = {
        "request_id": str(request_id),
        "draft_revision": draft.revision,
        "validated_revision": None,
        "validation_summary": summary,
        "updated_ids": [str(pk) for pk, _ in changes["updates"]],
        "created_ids": [str(pk) for pk, _ in changes["creates"]],
    }
    return complete(
        context, actor, master, draft, None, request_id, digest, result, "master.rows.batch"
    )


@audited_operation("master.import.rows.batch")
@transaction.atomic
def batch_import(context, master_id, draft_id, import_id, data):
    request_id, changes = batch_request(data, staging=True)
    actor, master, draft, preview = import_access(context, master_id, draft_id, import_id)
    from .authorization import master_access

    actor, master = master_access(context, master_id, "masters.import", write=True)
    require(actor, "masters.edit", master.scope_id, master.pk, hidden=True)
    draft = type(draft).objects.select_for_update().get(pk=draft.pk)
    preview = type(preview).objects.select_for_update().select_related("schema").get(pk=preview.pk)
    digest, replayed = receipt_result(actor, draft, preview, request_id, data)
    if replayed is not None:
        return replayed
    if draft.status != "draft" or preview.status != "preview":
        raise AccessError("conflict", 409)
    expected_revision(draft.revision, data["expected_draft_revision"])
    expected_revision(draft.revision, preview.draft_revision)
    expected_revision(preview.revision, data["expected_revision"])
    _, updates, creates = changed_rows(
        preview, changes, preview.schema.fields, draft.period, staging=True
    )
    ImportRow.objects.bulk_update(updates, ["values", "key_hash"], batch_size=500)
    number = preview.rows.aggregate(value=Max("source_row"))["value"] or 1
    ImportRow.objects.bulk_create(
        [
            ImportRow(
                preview=preview,
                source_row=number + index,
                locally_created=True,
                original_values={},
                **row,
            )
            for index, row in enumerate(creates, start=1)
        ],
        batch_size=500,
    )
    preview.revision += 1
    refresh_preview(preview)
    result = {
        "request_id": str(request_id),
        "revision": preview.revision,
        "draft_revision": draft.revision,
        "validation_summary": validation_counts(preview.summary),
        "can_confirm": preview.summary["is_valid"],
        "updated_ids": [str(pk) for pk, _ in changes["updates"]],
        "created_ids": [str(pk) for pk, _ in changes["creates"]],
    }
    return complete(
        context,
        actor,
        master,
        draft,
        preview,
        request_id,
        digest,
        result,
        "master.import.rows.batch",
    )
