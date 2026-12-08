"""Owner-isolated PSI loads, atomic persistence and retry-safe import."""

import hashlib

from django.db import transaction

from access.audit import event
from access.context import resolve_actor
from access.errors import AccessError

from .models import PretemporalLoad, PretemporalRow
from .parser import parse_archive


def describe(load):
    return {
        "id": str(load.pk),
        "filename": load.filename,
        "created_at": load.created_at.isoformat(),
        "files": load.files,
        "counts": {key: load.counts[key] for key in ("recepcionados", "pendientes", "otros")},
        "omitted_records": load.counts.get("omitted_records", 0),
        "headers": load.headers,
    }


def register(context, filename, payload):
    resolve_actor(context)
    # Retry identity includes the import policy. A new policy must not reuse an
    # immutable historical load that retained rows now excluded from import.
    digest = hashlib.sha256(b"pretemporal-requirement-v2\0" + payload).hexdigest()
    parsed = parse_archive(payload)
    if parsed.errors:
        return {
            "batch": None,
            "errors": parsed.errors,
            "records": parsed.records,
            "reused": False,
        }
    with transaction.atomic():
        actor = resolve_actor(context, for_update=True)
        existing = (
            PretemporalLoad.objects.defer("archive")
            .filter(owner_id=actor.pk, sha256=digest)
            .first()
        )
        if existing:
            return {
                "batch": describe(existing),
                "errors": [],
                "records": sum(existing.counts.values()),
                "reused": True,
            }
        if PretemporalLoad.objects.filter(owner_id=actor.pk).count() >= 100:
            raise AccessError(
                "conflict", 409, "Se alcanzó el límite de 100 cargas. Contacta al administrador."
            )
        load = PretemporalLoad.objects.create(
            owner_id=actor.pk,
            filename=filename,
            sha256=digest,
            headers=parsed.headers,
            files=parsed.files,
            counts={**parsed.counts, "omitted_records": parsed.omitted},
            archive=payload,
        )
        PretemporalRow.objects.bulk_create(
            [
                PretemporalRow(load=load, position=index, **row)
                for index, row in enumerate(parsed.rows, start=1)
            ],
            batch_size=500,
        )
        event(
            context.audit(actor),
            "pretemporal.upload",
            details={
                "load_id": str(load.pk),
                "records": len(parsed.rows),
                "files": parsed.files,
                "omitted_records": parsed.omitted,
            },
        )
        return {"batch": describe(load), "errors": [], "records": parsed.records, "reused": False}


def listing(context, page):
    actor = resolve_actor(context)
    query = (
        PretemporalLoad.objects.defer("archive")
        .filter(owner_id=actor.pk)
        .order_by("-created_at", "-id")
    )
    return {
        "count": query.count(),
        "results": [describe(load) for load in query[(page - 1) * 20 : page * 20]],
    }


def rows(context, load_id, category, ticket, page):
    actor = resolve_actor(context)
    load = PretemporalLoad.objects.defer("archive").filter(pk=load_id, owner_id=actor.pk).first()
    if load is None:
        raise AccessError("not_found", 404)
    query = load.rows.filter(category=category).order_by("position")
    if ticket:
        query = query.filter(ticket__icontains=ticket)
    return {
        "batch": describe(load),
        "count": query.count(),
        "results": list(
            query.values("position", "ticket", "category", "source_file", "source_row", "values")[
                (page - 1) * 50 : page * 50
            ]
        ),
    }
