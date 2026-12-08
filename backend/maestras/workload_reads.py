"""Authorized immutable Backs input for daily workload generation."""

from datetime import datetime
from zoneinfo import ZoneInfo

from django.db.models import F

from access.authorization import has
from access.context import resolve_actor
from access.errors import AccessError
from access.queries import readable_master_ids

from .authorization import master_access
from .models import Maestra, SourceFile, Version
from .source_queries import decode_source
from .validation import active_fields, fingerprint


def visible_references(context):
    actor = resolve_actor(context)
    masters = Maestra.objects.filter(kind="backs_agrupados", pk__in=readable_master_ids(actor))
    sources = SourceFile.objects.filter(
        master__in=masters, archived_at__isnull=True, status="available"
    )
    versions = Version.objects.filter(master__in=masters, archived_at__isnull=True)
    return {
        "source": list(sources.values_list("pk", flat=True)),
        "version": list(versions.values_list("pk", flat=True)),
    }


def latest(context):
    actor = resolve_actor(context)
    ids = Maestra.objects.filter(
        kind="backs_agrupados", pk__in=readable_master_ids(actor)
    ).values_list("pk", flat=True)
    month = datetime.now(ZoneInfo("America/Lima")).strftime("%Y-%m")
    candidates = []
    for master_id in ids:
        source = (
            SourceFile.objects.filter(
                master_id=master_id, archived_at__isnull=True, status="available", period__lte=month
            )
            .order_by("-period", F("registered_at").desc(nulls_last=True), "-id")
            .first()
        )
        version = (
            Version.objects.filter(master_id=master_id, archived_at__isnull=True, period__lte=month)
            .order_by("-period", "-version_number")
            .first()
        )
        if version and (source is None or version.period >= source.period):
            candidates.append((version.period, "version", version.pk, master_id))
        elif source:
            candidates.append((source.period, "source", source.pk, master_id))
    if not candidates:
        return None
    newest = max(item[0] for item in candidates)
    selected = [item for item in candidates if item[0] == newest]
    if len(selected) != 1:
        raise AccessError(
            "conflict", 409, "Hay más de una maestra Backs vigente. Revisa sus periodos."
        )
    _, kind, identifier, master_id = selected[0]
    return read(context, {"master_id": str(master_id), "kind": kind, "id": str(identifier)})


def authorize(context, reference, *, export=False, lock=False):
    actor, master = master_access(
        context, reference["master_id"], "masters.export" if export else "masters.read", write=lock
    )
    if master.kind != "backs_agrupados":
        raise AccessError("not_found", 404)
    model = SourceFile if reference["kind"] == "source" else Version
    query = model.objects.filter(pk=reference["id"], master=master, archived_at__isnull=True)
    if model is SourceFile:
        query = query.filter(status="available")
    record = query.select_related("schema").first()
    if record is None:
        raise AccessError("not_found", 404)
    return record, has(actor, "masters.export", master.scope_id, master.pk)


def read(context, reference):
    record, export_allowed = authorize(context, reference)
    if reference["kind"] == "source":
        _, fields, rows = decode_source(record)
        digest, name = record.sha256, record.name
    else:
        fields = active_fields(record.schema.fields)
        rows = [
            [values.get(field["id"]) or "" for field in fields]
            for values in record.rows.order_by("row_id").values_list("values", flat=True).iterator()
        ]
        digest = fingerprint([fields, rows])
        name = f"Backs Agrupados · {record.period} · versión {record.version_number}"
    metadata = {
        "master_id": str(record.master_id),
        "kind": reference["kind"],
        "id": str(record.pk),
        "period": record.period,
        "name": name,
        "sha256": digest,
    }
    return metadata, [field["source_name"] for field in fields], rows, export_allowed
