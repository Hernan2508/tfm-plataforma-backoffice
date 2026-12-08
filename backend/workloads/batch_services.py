"""Daily workload snapshots tied to their owner, PSI load and exact Backs source."""

import hashlib
import json
from zoneinfo import ZoneInfo

from django.db import transaction
from django.db.models import Q

from access.audit import event
from access.context import resolve_actor
from access.errors import AccessError
from maestras.public import (
    authorize_workload_source,
    latest_workload_source,
    visible_workload_sources,
)

from .classification import back_lookup, classify, column, counts, group_filename
from .models import PretemporalLoad, WorkloadBatch


def own_load(context, identifier):
    actor = resolve_actor(context)
    load = PretemporalLoad.objects.defer("archive").filter(pk=identifier, owner_id=actor.pk).first()
    if load is None:
        raise AccessError("not_found", 404)
    return load


def calculate(context, load):
    column(load.headers, "Quiebre")
    source = latest_workload_source(context)
    if source is None:
        raise AccessError(
            "conflict",
            409,
            "No hay una fuente vigente de Backs Agrupados disponible con tus permisos.",
        )
    reference, headers, values, can_export = source
    lookup = back_lookup(headers, values)
    total, received, groups = classify(
        load.headers,
        load.rows.order_by("position")
        .values("position", "category", "values")
        .iterator(chunk_size=500),
        lookup,
    )
    authorize_workload_source(context, reference)
    resolve_actor(context)
    return reference, total, received, groups, can_export


def classification(context, load_id):
    load = own_load(context, load_id)
    result = {
        "load_id": str(load.pk),
        "source": None,
        "reason": None,
        "counts": counts(),
        "received_counts": counts(),
        "eligible_count": 0,
        "can_generate": False,
        "groups": [],
    }
    try:
        source, total, received, groups, can_export = calculate(context, load)
    except AccessError as exc:
        if exc.code != "conflict":
            raise
        result["reason"] = str(exc.message)
        return result
    result.update(
        source=source,
        counts=total,
        received_counts=received,
        eligible_count=received["com"],
        can_generate=can_export and received["com"] > 0,
        groups=group_summaries(groups, load.created_at),
    )
    return result


def group_summaries(groups, created_at):
    """Expose downloadable file metadata without persisting a batch or row positions."""
    day = created_at.astimezone(ZoneInfo("America/Lima")).strftime("%Y%m%d")
    return [
        {
            "id": group["id"],
            "name": group["name"],
            "filename": group_filename(group, day),
            "record_count": len(group["positions"]),
        }
        for group in groups
    ]


def describe(context, batch):
    _, can_export = authorize_workload_source(context, batch.source)
    groups = group_summaries(batch.groups, batch.load.created_at)
    return {
        "id": str(batch.pk),
        "load_id": str(batch.load_id),
        "filename": batch.load.filename,
        "created_at": batch.created_at.isoformat(),
        "source": batch.source,
        "counts": batch.counts,
        "received_counts": batch.received_counts,
        "record_count": sum(group["record_count"] for group in groups),
        "groups": groups,
        "download_allowed": can_export,
    }


def create(context, data):
    load = own_load(context, data["load_id"])
    expected = data["source"]
    identity = hashlib.sha256(
        json.dumps(["workloads-v1", expected], sort_keys=True).encode()
    ).hexdigest()
    authorize_workload_source(context, expected, export=True)
    existing = (
        WorkloadBatch.objects.select_related("load").filter(load=load, identity=identity).first()
    )
    if existing:
        return {"batch": describe(context, existing), "reused": True}
    with transaction.atomic():
        actor = resolve_actor(context, for_update=True)
        authorize_workload_source(context, expected, export=True, lock=True)
        existing = (
            WorkloadBatch.objects.select_related("load")
            .filter(load=load, identity=identity)
            .first()
        )
        if existing:
            return {"batch": describe(context, existing), "reused": True}
        if WorkloadBatch.objects.filter(load__owner_id=actor.pk).count() >= 1000:
            raise AccessError("conflict", 409, "Se alcanzó el límite de 1.000 conjuntos de cargas.")
        source, total, received, groups, _ = calculate(context, load)
        if source != expected:
            raise AccessError(
                "conflict", 409, "La maestra vigente cambió. Actualiza el resumen antes de generar."
            )
        if not groups:
            raise AccessError(
                "conflict", 409, "No hay registros recepcionados de COM para generar cargas."
            )
        batch = WorkloadBatch.objects.create(
            load=load,
            source=source,
            identity=identity,
            counts=total,
            received_counts=received,
            groups=groups,
        )
        event(
            context.audit(actor),
            "workloads.generate",
            details={
                "batch_id": str(batch.pk),
                "load_id": str(load.pk),
                "master_id": source["master_id"],
                "source_id": source["id"],
                "records": received["com"],
                "groups": len(groups),
            },
        )
        return {"batch": describe(context, batch), "reused": False}


def listing(context, page):
    actor = resolve_actor(context)
    references = visible_workload_sources(context)
    query = (
        WorkloadBatch.objects.select_related("load")
        .defer("load__archive")
        .filter(load__owner_id=actor.pk)
        .filter(
            Q(source__kind="source", source__id__in=[str(pk) for pk in references["source"]])
            | Q(source__kind="version", source__id__in=[str(pk) for pk in references["version"]])
        )
        .order_by("-created_at", "-id")
    )
    return {
        "count": query.count(),
        "results": [describe(context, batch) for batch in query[(page - 1) * 20 : page * 20]],
    }


def record(context, identifier):
    actor = resolve_actor(context)
    batch = (
        WorkloadBatch.objects.select_related("load")
        .defer("load__archive")
        .filter(pk=identifier, load__owner_id=actor.pk)
        .first()
    )
    if batch is None:
        raise AccessError("not_found", 404)
    authorize_workload_source(context, batch.source)
    return batch
