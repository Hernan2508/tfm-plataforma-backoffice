"""Explicit local source registration, preserving originals without loading drafts."""

import hashlib
import re
from pathlib import Path
from uuid import uuid4

from django.db import transaction

from access import clock
from access.audit import event
from access.context import AuditContext
from access.errors import AccessError
from access.queries import user_summary
from access.resource_services import prepare_local_master_resource
from access.validation import identifier

from .files import MAX_FILE_BYTES, read_table
from .models import (
    Maestra,
    MasterEvent,
    ResponsibilityAssignment,
    ResponsibilityDesignation,
    SchemaSnapshot,
    SourceFile,
)
from .personal_schema import HEADERS as PERSONAL_HEADERS
from .personal_schema import is_period
from .source_storage import store_original
from .validation import diagnose, diagnostic, fields_from_headers, period_value

OCTOBER_SOURCE = {
    "name": "Dim_MatrizUnica_202610.csv",
    "sha256": "23434c7938fb8c63490856186a835906004f364e75c0fe6ec94a8fbc5432cfca",
    "kind": "matriz_unica",
    "period": "2026-10",
    "original": "202609",
}


@transaction.atomic
def prepare_catalog(scope_id, responsible_id, *, kind, name, actor_id, synthetic=False):
    """Privileged management command only; this never creates or updates a Grant."""
    scope_id, responsible_id = identifier(scope_id), identifier(responsible_id)
    candidate = user_summary(responsible_id)
    if candidate is None or candidate["scope_id"] != scope_id or candidate["status"] != "active":
        raise AccessError("validation_error", 400, "Responsable activo del ámbito requerido.")
    if kind not in {"matriz_unica", "backs_agrupados", "personal"}:
        raise AccessError("validation_error")
    actor_id = identifier(actor_id)
    actor = user_summary(actor_id)
    if actor is None or actor["status"] != "active" or actor["scope_id"] != scope_id:
        raise AccessError("validation_error")
    existing = (
        Maestra.objects.select_for_update()
        .filter(scope_id=scope_id, kind=kind, synthetic=synthetic)
        .first()
    )
    if existing:
        if not existing.responsibility_designations.filter(
            responsible_id=responsible_id, ended_at__isnull=True
        ).exists():
            raise AccessError(
                "conflict", 409, "El responsable existente requiere revisión explícita."
            )
        return existing
    resource = prepare_local_master_resource(scope_id, name)
    master = Maestra.objects.create(
        resource_id=resource["id"],
        scope_id=scope_id,
        kind=kind,
        responsible_id=responsible_id,
        synthetic=synthetic,
    )
    if kind == "personal":
        master.initial_schema = SchemaSnapshot.objects.create(
            master=master, fields=fields_from_headers(master.pk, kind, list(PERSONAL_HEADERS))
        )
        master.save(update_fields=["initial_schema"])
    legacy = ResponsibilityAssignment.objects.create(
        master=master, responsible_id=responsible_id, assigned_by_id=actor_id
    )
    ResponsibilityDesignation.objects.create(
        master=master,
        responsible_id=responsible_id,
        assigned_by_id=actor_id,
        assigned_at=legacy.assigned_at,
    )
    audit = event(AuditContext(uuid4(), actor_id, scope_id), "master.catalog.register")
    MasterEvent.objects.create(master=master, audit_id=audit.pk)
    return master


@transaction.atomic
def register_source(master_id, path, period, *, actor_id):
    """Called with an allowlisted local path by the management command, never by HTTP."""
    master = Maestra.objects.select_for_update().get(pk=master_id)
    period = period_value(period, master.kind)
    actor_id = identifier(actor_id)
    actor = user_summary(actor_id)
    if actor is None or actor["status"] != "active" or actor["scope_id"] != master.scope_id:
        raise AccessError("validation_error")
    path = Path(path).resolve()
    file_format = path.suffix.lower().lstrip(".")
    if (
        not path.is_file()
        or path.stat().st_size > MAX_FILE_BYTES
        or file_format not in {"csv", "xlsx"}
    ):
        raise AccessError("validation_error")
    content = path.read_bytes()
    digest = hashlib.sha256(content).hexdigest()
    previous = SourceFile.objects.filter(master=master, period=period, sha256=digest).first()
    if previous:
        if previous.archived_at is not None:
            raise AccessError(
                "conflict", 409, "La fuente ya fue retirada; registra una corrección nueva."
            )
        return previous
    headers, rows = read_table(content, file_format)
    fields = fields_from_headers(master.pk, master.kind, headers)
    schema = SchemaSnapshot.objects.filter(master=master, fields=fields).first()
    if schema is None:
        schema = SchemaSnapshot.objects.create(master=master, fields=fields)
    period_index = next(i for i, f in enumerate(fields) if is_period(f))
    original_periods = {r[period_index] for r in rows}
    original_period = next(iter(original_periods)) if len(original_periods) == 1 else None
    override = None
    corrections = []
    if (
        path.name == OCTOBER_SOURCE["name"]
        and digest == OCTOBER_SOURCE["sha256"]
        and master.kind == OCTOBER_SOURCE["kind"]
        and period == OCTOBER_SOURCE["period"]
        and original_period == OCTOBER_SOURCE["original"]
    ):
        override = period
        corrections = [
            {
                "field": "Periodo",
                "from": original_period,
                "to": "202610",
                "row_count": len(rows),
                "source_sha256": digest,
                "authorization": "Confirmación humana del autor, 2026-10-14",
            }
        ]
    mapped = [(uuid4(), {f["id"]: v for f, v in zip(fields, row, strict=True)}) for row in rows]
    extra = []
    if not override:
        wrong = [
            row_id
            for (row_id, _), row in zip(mapped, rows, strict=True)
            if row[period_index] != period.replace("-", "")
        ]
        if wrong:
            extra.append(
                diagnostic("period_mismatch", "error", wrong, [fields[period_index]["id"]])
            )
    summary, diagnostics = diagnose(fields, mapped, extra=extra)
    original_path, stored_digest = store_original(content, file_format)
    source = SourceFile.objects.create(
        master=master,
        name=path.name,
        period=period,
        original_period=original_period,
        sha256=stored_digest,
        format=file_format,
        original_path=original_path,
        schema=schema,
        status="available" if summary["is_valid"] else "blocked",
        row_count=len(rows),
        period_override=override,
        diagnostics=diagnostics,
        corrections=corrections,
        registered_at=clock.now(),
        registered_by_id=actor_id,
    )
    if master.initial_schema_id is None:
        master.initial_schema = schema
        master.save(update_fields=["initial_schema"])
    audit = event(AuditContext(uuid4(), actor_id, master.scope_id), "master.source.register")
    MasterEvent.objects.create(master=master, audit_id=audit.pk)
    if override:
        audit = event(
            AuditContext(uuid4(), actor_id, master.scope_id),
            "master.source.period_override",
            reason="Corrección de periodo autorizada; procedencia privada en registro de fuente.",
        )
        MasterEvent.objects.create(master=master, audit_id=audit.pk)
    return source


def source_period(path):
    match = re.search(r"(202[56])(0[1-9]|1[0-2])(?:_|\.)", Path(path).name)
    if not match:
        raise AccessError("validation_error", 400, "Nombre de fuente sin periodo reconocido.")
    return match[1] + "-" + match[2]
