"""Explicit deferred-work boundary; CPU and file parsing never own domain row locks."""

import csv
import io
import unicodedata
from types import SimpleNamespace
from uuid import uuid4, uuid5

from django.db import transaction

from access.errors import AccessError
from access.validation import identifier

from .authorization import draft_access, import_access, master_access, version_access
from .events import record_event
from .files import read_table, write_xlsx
from .import_services import diagnose_import_rows
from .models import ImportPreview, ImportRow, SourceFile
from .personal_schema import is_period, is_personal
from .quality_rules import current_snapshot, descriptor, require_supported, uses_current_rules
from .source_storage import read_original
from .validation import expected_revision, key_hash


def authorize(context, master_id, payload, *, check_revision=False, write=False):
    kind = payload["kind"]
    if payload.get("purpose") == "diagnostics":
        actor, master = master_access(context, master_id, "masters.export", write=write)
        ref = payload["context"]
        actor, master, draft, preview = import_access(
            context, master_id, identifier(ref["draft_id"]), identifier(ref["import_id"])
        )
        if write:
            draft = (
                type(draft).objects.select_for_update().select_related("schema").get(pk=draft.pk)
            )
            preview = (
                type(preview)
                .objects.select_for_update()
                .select_related("schema")
                .get(pk=preview.pk)
            )
        if check_revision:
            expected_revision(preview.revision, ref["expected_revision"])
            expected_revision(draft.revision, ref["expected_draft_revision"])
        return actor, master, draft, preview

    if kind == "import":
        actor, master, target = draft_access(
            context,
            master_id,
            identifier(payload["draft_id"]),
            "masters.import",
            write=write,
            expected=payload["expected_revision"] if check_revision else None,
        )
        if not write and check_revision:
            expected_revision(target.revision, payload["expected_revision"])
        if check_revision and target.status != "draft":
            raise AccessError("conflict", 409)
        if (
            payload.get("source_id")
            and not SourceFile.objects.filter(
                pk=identifier(payload["source_id"]),
                master=master,
                period=target.period,
                archived_at__isnull=True,
            ).exists()
        ):
            raise AccessError("not_found", 404)
        return actor, master, target
    if kind == "validate":
        result = import_access(
            context,
            master_id,
            identifier(payload["draft_id"]),
            identifier(payload["import_id"]),
            write=write,
            expected=payload["expected_revision"] if check_revision else None,
            expected_draft=payload["expected_draft_revision"] if check_revision else None,
        )
        if not write and check_revision:
            expected_revision(result[2].revision, payload["expected_draft_revision"])
            expected_revision(result[3].revision, payload["expected_revision"])
            expected_revision(result[2].revision, result[3].draft_revision)
            if result[3].status == "confirmed":
                raise AccessError("conflict", 409)
        return result
    ref = payload["context"]
    actor, master = master_access(context, master_id, "masters.export", write=write)
    if ref["kind"] == "source":
        target = (
            SourceFile.objects.select_related("schema")
            .filter(pk=identifier(ref["source_id"]), master=master)
            .first()
        )
        if target is None:
            raise AccessError("not_found", 404)
        return actor, master, target
    if ref["kind"] == "version":
        return version_access(context, master_id, identifier(ref["version_id"]), "masters.export")
    if ref["kind"] == "import":
        result = import_access(
            context,
            master_id,
            identifier(ref["draft_id"]),
            identifier(ref["import_id"]),
            write=write,
            expected=ref["expected_revision"] if check_revision else None,
            expected_draft=ref["expected_draft_revision"] if check_revision else None,
        )
        if check_revision and not write:
            expected_revision(result[2].revision, ref["expected_draft_revision"])
            expected_revision(result[3].revision, ref["expected_revision"])
        return result
    result = draft_access(
        context,
        master_id,
        identifier(ref["draft_id"]),
        "masters.export",
        write=write,
        expected=ref["expected_revision"] if check_revision else None,
    )
    if check_revision and not write:
        expected_revision(result[2].revision, ref["expected_revision"])
    return result


def snapshot(context, master_id, payload, *, checkpoint=None):
    if payload.get("purpose") == "diagnostics":
        return report_snapshot(context, master_id, payload, checkpoint)
    # Short consistent snapshot; parsing, diagnostics and serialization happen after commit.
    with transaction.atomic():
        items = authorize(context, master_id, payload, check_revision=True, write=True)
        target = items[-1]
        fields = target.schema.fields
        result = {
            "fields": fields,
            "period": items[2].period,
            "target_id": target.pk,
            "schema_id": target.schema_id,
            "quality_snapshot": getattr(target, "quality_snapshot", None),
        }
        if payload["kind"] in ("import", "validate") and uses_current_rules(fields):
            require_supported(result["quality_snapshot"], fields)
            result["quality_snapshot"] = current_snapshot(items[1], fields)
        if payload["kind"] == "import":
            source = (
                SourceFile.objects.filter(pk=payload.get("source_id")).first()
                if payload.get("source_id")
                else None
            )
            result["source"] = source
            result["revision"] = target.revision
        elif payload["kind"] == "validate":
            result["rows"] = list(
                target.rows.filter(retired=False)
                .order_by("source_row")
                .values("id", "row_id", "values", "key_hash", "source_row")
            )
        elif payload["context"]["kind"] == "source":
            result["source"] = target
        else:
            rows = target.rows.all()
            if payload["context"]["kind"] == "import":
                rows = rows.filter(retired=False)
            result["rows"] = list(rows.order_by("pk").values_list("values", flat=True))
        return result


def compute(payload, snap, content, file_format, progress):
    fields, period = snap["fields"], snap["period"]
    if payload.get("purpose") == "diagnostics":
        from .import_diagnostics import report

        return report(
            fields, snap["observation_rows"], progress, known_total=snap["observation_count"]
        )
    if payload["kind"] == "import":
        source = snap["source"]
        if source:
            content, file_format = read_original(source), source.format
        headers, raw = read_table(
            content,
            file_format,
            expected_metadata=None
            if source
            else {
                "master_id": payload["_master_id"],
                "schema_id": str(snap["schema_id"]),
                "revision": str(snap["revision"]),
                "period": period,
            },
        )
        selected = [f for f in fields if not f["retired"]]
        if headers != [f["source_name"] for f in selected]:
            raise AccessError("validation_error")
        if not raw:
            raise AccessError(
                "validation_error",
                400,
                "El archivo no contiene registros. Añade datos debajo de la cabecera.",
            )
        records = []
        for index, values in enumerate(raw, 2):
            row_id = uuid5(source.pk, str(index)) if source and is_personal(fields) else uuid4()
            mapped = {f["id"]: v for f, v in zip(selected, values, strict=True)}
            original = dict(mapped)
            if source and source.period_override:
                for f in selected:
                    if is_period(f):
                        mapped[f["id"]] = source.period_override.replace("-", "")
            records.append(
                ImportRow(
                    source_row=index,
                    values=mapped,
                    original_values=original,
                    row_id=row_id,
                    key_hash=key_hash(fields, mapped, row_id=row_id),
                )
            )
            if len(records) % 500 == 0:
                progress(len(records), len(raw))
        summary, diagnostics = diagnose_import_rows(
            fields, period, records, quality_snapshot=snap["quality_snapshot"]
        )
        progress(len(records), len(raw))
        return {"rows": records, "summary": summary, "diagnostics": diagnostics}
    if payload["kind"] == "validate":
        records = [SimpleNamespace(**r) for r in snap["rows"]]
        summary, diagnostics = diagnose_import_rows(
            fields, period, records, quality_snapshot=snap["quality_snapshot"]
        )
        progress(len(records), len(records))
        return {"rows": records, "summary": summary, "diagnostics": diagnostics}
    if "source" in snap:
        # Original source values, never the import period override.
        source = snap["source"]
        headers, raw = read_table(read_original(source), source.format)
        selected = [f for f in fields if not f["retired"]]
        if headers != [f["source_name"] for f in selected]:
            raise AccessError("validation_error")
        records = [{f["id"]: v for f, v in zip(selected, row, strict=True)} for row in raw]
    else:
        records = snap["rows"]
    if payload["format"] == "xlsx":
        output = write_xlsx(
            fields,
            records,
            {"master_id": payload["_master_id"], "schema_id": snap["schema_id"], "period": period},
        )
    else:
        output = safe_csv(fields, records)
    progress(len(records), len(records))
    return {"content": output}


def safe_csv(fields, records):
    selected = [f for f in fields if not f["retired"]]
    stream = io.StringIO(newline="")
    writer = csv.writer(stream)
    for row in (
        [f["source_name"] for f in selected],
        *([r.get(f["id"]) for f in selected] for r in records),
    ):
        values = ["" if v is None else str(v) for v in row]
        for value in values:
            # Inspect a compatibility-normalized copy, including full-width prefixes.
            # The original values below are never normalized or rewritten.
            checked = unicodedata.normalize("NFKC", value)
            stripped = checked.lstrip(" \t\r\n\v\f\ufeff")
            if stripped.startswith(("=", "+", "-", "@")) or (value and ord(value[0]) < 32):
                raise AccessError(
                    "validation_error", 400, "El CSV contiene texto inseguro. Usa XLSX."
                )
        writer.writerow(values)
    return stream.getvalue().encode("utf-8-sig")


def commit(context, master_id, payload, snap, computed, *, original_path="", original_sha256=""):
    """Caller owns the same transaction as the durable terminal job state."""
    actor, master, *targets = authorize(
        context, master_id, payload, check_revision=True, write=True
    )
    if payload["kind"] == "export":
        return None
    draft = targets[0]
    require_supported(snap["quality_snapshot"], draft.schema.fields)
    if uses_current_rules(draft.schema.fields) and (
        snap["quality_snapshot"] is None
        or snap["quality_snapshot"].rules != descriptor(draft.schema.fields)
    ):
        raise AccessError("conflict", 409, "Las reglas cambiaron; vuelve a validar la importación.")
    if payload["kind"] == "import":
        preview = ImportPreview.objects.create(
            draft=draft,
            schema=draft.schema,
            source=snap["source"],
            draft_revision=draft.revision,
            quality_snapshot=snap["quality_snapshot"],
            created_by_id=actor.pk,
            original_path=original_path,
            original_sha256=original_sha256,
            summary=computed["summary"],
            diagnostics=computed["diagnostics"],
        )
        for row in computed["rows"]:
            row.preview = preview
        ImportRow.objects.bulk_create(computed["rows"], batch_size=500)
        action = "master.import.create"
    else:
        preview = targets[-1]
        if preview.quality_snapshot_id != getattr(snap["quality_snapshot"], "pk", None):
            preview.quality_snapshot = snap["quality_snapshot"]
            preview.revision += 1
        preview.summary, preview.diagnostics = computed["summary"], computed["diagnostics"]
        preview.save(update_fields=["summary", "diagnostics", "quality_snapshot", "revision"])
        rows = [ImportRow(id=r.id, diagnostics=r.diagnostics) for r in computed["rows"]]
        ImportRow.objects.bulk_update(rows, ["diagnostics"], batch_size=500)
        action = "master.import.validate"
    record_event(context, actor, master, action, draft=draft, preview=preview)
    return {"draft_id": str(draft.pk), "import_id": str(preview.pk)}


def report_snapshot(context, master_id, payload, checkpoint):
    from .import_diagnostics import observations, rows_snapshot

    if transaction.get_connection().in_atomic_block:
        raise RuntimeError("Report snapshot must not hold an outer transaction")
    actor, master, draft, preview = authorize(context, master_id, payload, check_revision=True)
    fields = preview.schema.fields
    records = []
    count = 0
    last = 0
    iterator = rows_snapshot(preview).iterator(chunk_size=64)
    try:
        for number, row in enumerate(iterator, 1):
            count += sum(1 for _ in observations(fields, [row]))
            if count > 100000:
                raise AccessError("service_unavailable", 503)
            records.append(row)
            if checkpoint and (count - last >= 500 or number % 500 == 0):
                checkpoint(count, None)
                last = count
    finally:
        iterator.close()
    # The cursor captured one MVCC snapshot. A concurrent edit/permission change
    # discards it before computation; final job commit repeats auth and CAS as usual.
    authorize(context, master_id, payload, check_revision=True)
    return {
        "fields": fields,
        "period": draft.period,
        "target_id": preview.pk,
        "schema_id": preview.schema_id,
        "quality_snapshot": preview.quality_snapshot,
        "observation_rows": records,
        "observation_count": count,
    }
