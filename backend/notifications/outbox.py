"""Canonical durable events; only the distributor locks recipient inbox clocks."""

import hashlib
import json
from datetime import timedelta
from uuid import uuid4

from django.db import transaction

from access import clock
from maestras.public import publication_notice_recipients

from .models import InboxChange, InboxState, Notification, NotificationOutbox


def bind_event(actor_id, event_id, kind, reference):
    if not transaction.get_connection().in_atomic_block:
        raise RuntimeError("Event binding requires the domain transaction")
    if (actor_id is None) != (kind == "access_request.received"):
        raise RuntimeError("Notice actor kind mismatch")
    if kind == "access_request.received":
        from uuid import UUID

        from access.access_request_notices import verified_event_exists

        if (
            set(reference) != {"access_request_id", "recipient_ids", "target_url"}
            or reference["target_url"] != "/users?tab=access-requests"
        ):
            raise RuntimeError("Invalid access request notice")
        request_id = UUID(reference["access_request_id"])
        if not isinstance(reference["recipient_ids"], list) or any(
            str(UUID(value)) != value for value in reference["recipient_ids"]
        ):
            raise RuntimeError("Invalid access request recipients")
        if not verified_event_exists(request_id, event_id):
            raise RuntimeError("Invalid verified request event")
    fingerprint = hashlib.sha256(
        json.dumps(
            {"actor": str(actor_id), "kind": kind, "reference": reference},
            sort_keys=True,
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
    ).hexdigest()
    for old in Notification.objects.filter(event_id=event_id).values(
        "owner_id", "kind", "resource_id", "target_url", "access_request_id"
    ):
        if old["kind"] != kind or (
            kind not in {"master.published", "access_request.received"}
            and old["owner_id"] != actor_id
        ):
            raise RuntimeError("Notice event identity mismatch")
        if (
            kind == "access_request.received"
            and str(old["access_request_id"]) != reference["access_request_id"]
        ):
            raise RuntimeError("Notice event identity mismatch")
        if "resource_id" in reference and str(old["resource_id"]) != reference["resource_id"]:
            raise RuntimeError("Notice event identity mismatch")
        if "target_url" in reference and old["target_url"] != reference["target_url"]:
            raise RuntimeError("Notice event identity mismatch")
    item, _ = NotificationOutbox.objects.get_or_create(
        event_id=event_id,
        defaults={
            "actor_id": actor_id,
            "kind": kind,
            "reference": reference,
            "fingerprint": fingerprint,
        },
    )
    if item.actor_id != actor_id or item.kind != kind or item.fingerprint != fingerprint:
        raise RuntimeError("Notice event identity mismatch")
    return item


def enqueue_refresh(actor_id, reference=None):
    return bind_event(actor_id, uuid4(), "inbox.changed", reference or {})


def claim_event():
    with transaction.atomic():
        item = (
            NotificationOutbox.objects.select_for_update(skip_locked=True)
            .filter(status="pending", available_at__lte=clock.now())
            .order_by("created_at", "event_id")
            .first()
        )
        if item is None:
            item = (
                NotificationOutbox.objects.select_for_update(skip_locked=True)
                .filter(status="running", lease_until__lte=clock.now())
                .order_by("created_at")
                .first()
            )
        if item is None:
            return None
        item.status = "running"
        item.attempts += 1
        item.claim_token = uuid4()
        item.lease_until = clock.now() + timedelta(seconds=60)
        item.save(update_fields=["status", "attempts", "claim_token", "lease_until"])
        return item.event_id, item.claim_token


def distribute_once():
    claim = claim_event()
    if claim is None:
        return False
    try:
        return distribute_claim(claim)
    except Exception:
        item = NotificationOutbox.objects.filter(
            event_id=claim[0], claim_token=claim[1], status="running"
        ).first()
        if item is not None:
            terminal = item.attempts >= 5
            NotificationOutbox.objects.filter(
                event_id=claim[0], claim_token=claim[1], status="running"
            ).update(
                status="failed" if terminal else "pending",
                error_code="service_unavailable",
                available_at=clock.now() + timedelta(seconds=min(60, 2**item.attempts)),
                finished_at=clock.now() if terminal else None,
            )
        return True


def distribute_claim(claim):
    with transaction.atomic():
        item = (
            NotificationOutbox.objects.select_for_update()
            .filter(event_id=claim[0], claim_token=claim[1], status="running")
            .first()
        )
        if item is None:
            return True
        owners = [item.actor_id]
        if item.kind == "master.published":
            owners = publication_notice_recipients(
                item.event_id, item.reference["resource_id"], item.reference["version_id"]
            )
        if item.kind == "access_request.received":
            from access.access_request_notices import notice_recipients

            owners = [
                pk
                for pk in notice_recipients(item.reference["access_request_id"])
                if str(pk) in item.reference["recipient_ids"]
            ]
        # No actor User lock is acquired here; all clock locks use the same UUID order.
        for owner_id in sorted(set(owners), key=str):
            state, _ = InboxState.objects.get_or_create(owner_id=owner_id)
            state = InboxState.objects.select_for_update().get(pk=owner_id)
            if InboxChange.objects.filter(owner_id=owner_id, outbox=item).exists():
                continue
            if item.kind == "master.published":
                Notification.objects.get_or_create(
                    event_id=item.event_id,
                    owner_id=owner_id,
                    defaults={
                        "kind": "master.published",
                        "title": "Versión publicada",
                        "message": "La versión de la maestra se publicó correctamente.",
                        "resource_id": item.reference["resource_id"],
                        "target_url": item.reference["target_url"],
                    },
                )
            if item.kind == "access_request.received":
                Notification.objects.get_or_create(
                    event_id=item.event_id,
                    owner_id=owner_id,
                    defaults={
                        "kind": item.kind,
                        "title": "Solicitud de acceso",
                        "message": "Hay una solicitud de acceso verificada para revisar.",
                        "target_url": "/users?tab=access-requests",
                        "access_request_id": item.reference["access_request_id"],
                    },
                )
            state.revision += 1
            state.save(update_fields=["revision"])
            InboxChange.objects.create(owner_id=owner_id, outbox=item, revision=state.revision)
        item.status = "dispatched"
        item.finished_at = clock.now()
        item.save(update_fields=["status", "finished_at"])
    return True
