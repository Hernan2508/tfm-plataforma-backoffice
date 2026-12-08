"""Editable isolated import staging and explicit atomic replacement."""

from uuid import uuid4, uuid5

from django.db import connection, transaction

from access.audit import audited_operation
from access.authorization import require
from access.errors import AccessError
from access.validation import identifier

from .authorization import draft_access, import_access, master_access
from .draft_services import save_content
from .events import record_event
from .files import read_table
from .models import ImportPreview, ImportRow, SourceFile
from .observation_summary import SUMMARY_KEY, WHITESPACE_KEY, summarize_observations
from .personal_schema import is_period, is_personal
from .quality_rules import blank_rule, current_snapshot, require_supported, uses_current_rules
from .validation import diagnose, diagnostic, fingerprint, key_hash, row_values


def refresh_preview(preview):
    if uses_current_rules(preview.schema.fields):
        require_supported(preview.quality_snapshot, preview.schema.fields)
        snapshot = current_snapshot(preview.draft.master, preview.schema.fields)
        if preview.quality_snapshot_id != snapshot.pk:
            preview.quality_snapshot = snapshot
            preview.revision += 1
    rows = list(
        preview.rows.filter(retired=False)
        .only("id", "preview_id", "row_id", "values", "key_hash", "source_row", "diagnostics")
        .order_by("source_row")
    )
    previous_diagnostics = [row.diagnostics for row in rows]
    preview.summary, preview.diagnostics = diagnose_import_rows(
        preview.schema.fields, preview.draft.period, rows, quality_snapshot=preview.quality_snapshot
    )
    changed = [
        row
        for row, previous in zip(rows, previous_diagnostics, strict=True)
        if row.diagnostics != previous
    ]
    if changed:
        ImportRow.objects.bulk_update(changed, ["diagnostics"], batch_size=500)
    preview.save(update_fields=["revision", "summary", "diagnostics", "quality_snapshot"])


def diagnose_import_rows(fields, period, rows, *, quality_snapshot=None):
    """Shared pure diagnostics for synchronous edits and deferred validation."""
    if is_personal(fields):
        from .personal_rules import diagnose_personal

        require_supported(quality_snapshot, fields)
        summary, diagnostics, memberships = diagnose_personal(
            fields, ((row.row_id, row.values) for row in rows), period=period
        )
        for row in rows:
            row.diagnostics = memberships[row.row_id]
        summary[SUMMARY_KEY] = summarize_observations(fields, rows)
        return summary, diagnostics
    blank_code, blank_severity, required_ids = blank_rule(fields, quality_snapshot)
    extra = []
    wrong_period = []
    period_fields = [f for f in fields if is_period(f)]
    for row in rows:
        for field in period_fields:
            value = row.values.get(field["id"])
            if value != period.replace("-", "") and not (
                blank_code == "required_field_blank" and not (value or "").strip()
            ):
                wrong_period.append(row.row_id)
    if wrong_period:
        extra.append(
            diagnostic("period_mismatch", "error", wrong_period, [f["id"] for f in period_fields])
        )
    summary, diagnostics = diagnose(
        fields,
        ((row.row_id, row.values) for row in rows),
        extra=extra,
        quality_snapshot=quality_snapshot,
    )
    # Build complete membership rather than relying on bounded diagnostic examples.
    groups = {}
    for row in rows:
        groups.setdefault(row.key_hash, []).append(row.row_id)
    for row in rows:
        issues = []
        blank_fields = []
        if len(groups[row.key_hash]) > 1:
            issues.append(
                diagnostic(
                    "duplicate_key",
                    "error",
                    [row.row_id],
                    [f["id"] for f in fields if f["is_key"]],
                    count=1,
                )
            )
        for field in fields:
            if field["retired"]:
                continue
            value = row.values.get(field["id"])
            if not (value or "").strip() and (required_ids is None or field["id"] in required_ids):
                blank_fields.append(field["id"])
            if (
                is_period(field)
                and value != period.replace("-", "")
                and not (blank_code == "required_field_blank" and not (value or "").strip())
            ):
                issues.append(diagnostic("period_mismatch", "error", [row.row_id], [field["id"]]))
        if blank_fields:
            issues.append(
                diagnostic(
                    blank_code, blank_severity, [row.row_id], blank_fields, count=len(blank_fields)
                )
            )
        row.diagnostics = issues
    observations = summarize_observations(fields, rows)
    if information := observations.pop("key_whitespace", None):
        summary[WHITESPACE_KEY] = information
    summary[SUMMARY_KEY] = observations
    return summary, diagnostics


@audited_operation("master.import.create")
@transaction.atomic
def create_preview(context, master_id, draft_id, data, *, content=None, file_format=None):
    actor, master, draft = draft_access(
        context,
        master_id,
        draft_id,
        "masters.import",
        write=True,
        expected=data["expected_revision"],
    )
    if data.get("mode") != "replace":
        raise AccessError("validation_error")
    require_supported(draft.quality_snapshot, draft.schema.fields)
    source = None
    if data.get("source_id"):
        source = SourceFile.objects.filter(
            pk=identifier(data["source_id"]),
            master=master,
            period=draft.period,
            archived_at__isnull=True,
        ).first()
        if source is None:
            raise AccessError("not_found", 404)
        from .source_storage import read_original

        content, file_format = read_original(source), source.format
    headers, source_rows = read_table(
        content,
        file_format,
        expected_metadata={
            "master_id": str(master.pk),
            "schema_id": str(draft.schema_id),
            "revision": str(draft.revision),
            "period": draft.period,
        }
        if source is None
        else None,
    )
    fields = [f for f in draft.schema.fields if not f["retired"]]
    if headers != [f["source_name"] for f in fields]:
        raise AccessError("validation_error", 400, "La estructura no coincide con el borrador.")
    if not source_rows:
        raise AccessError(
            "validation_error",
            400,
            "El archivo no contiene registros. Añade datos debajo de la cabecera.",
        )
    preview = ImportPreview.objects.create(
        draft=draft,
        schema=draft.schema,
        source=source,
        draft_revision=draft.revision,
        quality_snapshot=(
            current_snapshot(master, draft.schema.fields)
            if uses_current_rules(draft.schema.fields)
            else draft.quality_snapshot
        ),
        created_by_id=actor.pk,
    )
    if source is None:
        from .source_storage import store_original

        preview.original_path, preview.original_sha256 = store_original(content, file_format)
        preview.save(update_fields=["original_path", "original_sha256"])
    records = []
    for number, values in enumerate(source_rows, start=2):
        row_id = uuid5(source.pk, str(number)) if source and is_personal(fields) else uuid4()
        mapped = {f["id"]: value for f, value in zip(fields, values, strict=True)}
        original = dict(mapped)
        if source and source.period_override:
            for field in fields:
                if is_period(field):
                    mapped[field["id"]] = source.period_override.replace("-", "")
        records.append(
            ImportRow(
                preview=preview,
                source_row=number,
                values=mapped,
                original_values=original,
                row_id=row_id,
                key_hash=key_hash(fields, mapped, row_id=row_id),
            )
        )
    ImportRow.objects.bulk_create(records, batch_size=500)
    refresh_preview(preview)
    record_event(context, actor, master, "master.import.create", draft=draft, preview=preview)
    return preview


@audited_operation("master.import.row.update")
@transaction.atomic
def change_import_row(context, master_id, draft_id, import_id, row_id, data, *, retire=False):
    actor, master, draft, preview = import_access(
        context,
        master_id,
        draft_id,
        import_id,
        write=True,
        expected=data["expected_revision"],
        expected_draft=data["expected_draft_revision"],
    )
    require(actor, "masters.edit", master.scope_id, master.pk, hidden=True)
    row = preview.rows.filter(row_id=identifier(row_id), retired=False).first()
    if row is None:
        raise AccessError("not_found", 404)
    if retire:
        row.retired = True
        row.save(update_fields=["retired"])
    else:
        row.values = row_values(
            preview.schema.fields, data["values"], draft.period, base=row.values
        )
        row.key_hash = key_hash(preview.schema.fields, row.values, row_id=row.row_id)
        row.save(update_fields=["values", "key_hash"])
    preview.revision += 1
    refresh_preview(preview)
    record_event(
        context,
        actor,
        master,
        "master.import.row.retire" if retire else "master.import.row.update",
        draft=draft,
        preview=preview,
    )
    return preview, row


@audited_operation("master.import.validate")
@transaction.atomic
def validate_preview(context, master_id, draft_id, import_id, data):
    actor, master, draft, preview = import_access(
        context,
        master_id,
        draft_id,
        import_id,
        write=True,
        expected=data["expected_revision"],
        expected_draft=data["expected_draft_revision"],
    )
    refresh_preview(preview)
    record_event(context, actor, master, "master.import.validate", draft=draft, preview=preview)
    return preview


@audited_operation("master.import.confirm")
@transaction.atomic
def confirm_preview(context, master_id, draft_id, import_id, data):
    actor, master = master_access(context, master_id, "masters.import", write=True)
    request_id = identifier(data["request_id"])
    digest = fingerprint(
        {
            "actor": str(actor.pk),
            "master": str(master.pk),
            "draft": str(draft_id),
            "import": str(import_id),
            "data": data,
        }
    )
    previous = (
        ImportPreview.objects.select_related("draft", "schema")
        .filter(confirm_request_id=request_id)
        .first()
    )
    if previous:
        if previous.confirm_fingerprint != digest:
            raise AccessError("conflict", 409)
        if previous.draft.status == "discarded":
            raise AccessError("not_found", 404)
        return previous, previous.draft
    actor, master, draft, preview = import_access(
        context,
        master_id,
        draft_id,
        import_id,
        write=True,
        expected=data["expected_revision"],
        expected_draft=data["expected_draft_revision"],
    )
    if data.get("confirm_replace") is not True:
        raise AccessError("validation_error")
    if preview.source_id and preview.source.archived_at is not None:
        raise AccessError(
            "conflict", 409, "La fuente fue retirada; crea una importación corregida."
        )
    previous_revision = preview.revision
    refresh_preview(preview)
    if preview.revision != previous_revision:
        raise AccessError("conflict", 409, "Las reglas cambiaron; vuelve a validar la importación.")
    if preview.summary["row_count"] == 0:
        raise AccessError(
            "conflict", 409, "No puedes reemplazar el borrador con una importación sin registros."
        )
    if not preview.summary["is_valid"]:
        raise AccessError("conflict", 409, "Corrige los errores de importación.")
    draft.rows.all().delete()
    # Both tables belong to this module. Copy validated JSON in PostgreSQL instead
    # of downloading and serializing it again; existing uniqueness checks apply.
    with connection.cursor() as cursor:
        cursor.execute(
            'INSERT INTO "maestras_draftrow" ("draft_id", "row_id", "values", "key_hash") '
            'SELECT %s, "row_id", "values", "key_hash" FROM "maestras_importrow" '
            'WHERE "preview_id" = %s AND "retired" = false ORDER BY "source_row", "id"',
            [draft.pk, preview.pk],
        )
        if cursor.rowcount != preview.summary["row_count"]:
            raise AccessError("conflict", 409, "La importación cambió; vuelve a validarla.")
    save_content(draft, actor)
    preview.status = "confirmed"
    preview.confirm_request_id, preview.confirm_fingerprint = request_id, digest
    preview.save(update_fields=["status", "confirm_request_id", "confirm_fingerprint"])
    record_event(context, actor, master, "master.import.confirm", draft=draft, preview=preview)
    return preview, draft
