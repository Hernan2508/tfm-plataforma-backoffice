"""Accountless verification and atomic, explicitly authorized invitation decisions."""

import secrets
from datetime import timedelta

from django.conf import settings
from django.db import transaction

from notifications.services import publish_access_request_notice
from operations.public import previous_receipt, record_receipt

from . import clock
from .access_request_queries import configured_areas, review_recipients, visible_requests
from .access_request_rules import admission_lock, fingerprint, seal, text, unseal
from .account_services import create_account
from .audit import event
from .authorization import lock_scopes
from .context import resolve_actor
from .errors import AccessError
from .invitation_rules import assignment_input
from .mail import deliver
from .models import (
    AccessRequest,
    AccessRequestArea,
    AccessRequestEmailSlot,
    AccessRequestMail,
    AccessRequestVerification,
    User,
)
from .validation import identifier


def capacity():
    if (
        AccessRequest.objects.filter(
            status="awaiting_verification", expires_at__gt=clock.now()
        ).count()
        >= settings.ACCESS_REQUEST_UNVERIFIED_CAPACITY
        or AccessRequestMail.objects.filter(status__in=["pending", "retry", "sending"]).count()
        >= settings.ACCESS_REQUEST_MAIL_CAPACITY
    ):
        raise AccessError("service_unavailable", 503)


def queue_verification(item, slot, correlation_id):
    from .access_request_mail import enqueue

    now = clock.now()
    previous = item.verifications.order_by("-generation").first()
    item.verifications.filter(consumed_at__isnull=True, revoked_at__isnull=True).update(
        revoked_at=now
    )
    AccessRequestMail.objects.filter(
        verification__request=item, status__in=["pending", "retry"]
    ).update(status="blocked", error_code="link_invalidated", encrypted_payload=b"")
    token = secrets.token_urlsafe(32)
    verification = AccessRequestVerification.objects.create(
        request=item,
        generation=previous.generation + 1 if previous else 1,
        digest=fingerprint("token", token),
        payload_hash=item.payload_hash,
        expires_at=min(
            clock.now() + timedelta(seconds=settings.ACCESS_REQUEST_TTL_SECONDS), item.expires_at
        ),
    )
    enqueue(
        verification, unseal("submission", item.encrypted_payload)["email"], token, correlation_id
    )
    slot.last_sent_at = now
    slot.save(update_fields=["last_sent_at"])


def cooled(slot):
    return (
        slot.last_sent_at is None
        or slot.last_sent_at + timedelta(seconds=settings.ACCESS_REQUEST_COOLDOWN_SECONDS)
        <= clock.now()
    )


def routing_enabled(email):
    return email.endswith(".test") or settings.ACCESS_MAIL_MODE == "gmail"


@transaction.atomic
def submit(submission_id, private, correlation_id, *, email_allowed=True):
    admission_lock()
    areas = list(configured_areas().filter(code__in=private["area_codes"]))
    if len(areas) != len(private["area_codes"]):
        raise AccessError("validation_error", 400)
    # Evaluate finite capacity before any existence-dependent suppression.
    capacity()
    if not email_allowed:
        return
    email = private["email"]
    if User.objects.filter(email__iexact=email).exists() or not routing_enabled(email):
        return
    if AccessRequest.objects.filter(submission_id=submission_id).exists():
        return
    hashed = fingerprint("email", email)
    slot, _ = AccessRequestEmailSlot.objects.get_or_create(email_hash=hashed)
    slot = AccessRequestEmailSlot.objects.select_for_update().get(pk=hashed)
    if not cooled(slot):
        return
    old = AccessRequest.objects.select_for_update().filter(pk=slot.active_request_id).first()
    if old and old.status not in ("rejected", "expired"):
        if old.status != "awaiting_verification" or old.expires_at > clock.now():
            return
        old.status = "expired"
        old.save(update_fields=["status"])
    item = AccessRequest.objects.create(
        submission_id=submission_id,
        email_hash=hashed,
        encrypted_payload=seal("submission", private),
        payload_hash=fingerprint("submission", private),
        expires_at=clock.now() + timedelta(seconds=settings.ACCESS_REQUEST_WINDOW_SECONDS),
    )
    AccessRequestArea.objects.bulk_create(
        [AccessRequestArea(request=item, area=area) for area in areas]
    )
    slot.active_request = item
    slot.save(update_fields=["active_request"])
    queue_verification(item, slot, correlation_id)


@transaction.atomic
def resend(email, correlation_id, *, email_allowed=True):
    admission_lock()
    capacity()
    if (
        not email_allowed
        or User.objects.filter(email__iexact=email).exists()
        or not routing_enabled(email)
    ):
        return
    slot = (
        AccessRequestEmailSlot.objects.select_for_update()
        .filter(pk=fingerprint("email", email))
        .first()
    )
    if slot is None or not cooled(slot):
        return
    item = (
        AccessRequest.objects.select_for_update()
        .filter(pk=slot.active_request_id, status="awaiting_verification")
        .first()
    )
    if item is None:
        return
    if item.expires_at <= clock.now():
        item.status = "expired"
        item.save(update_fields=["status"])
        return
    queue_verification(item, slot, correlation_id)


@transaction.atomic
def confirm(token):
    admission_lock()
    verification = AccessRequestVerification.objects.filter(
        digest=fingerprint("token", token)
    ).first()
    if verification is None:
        raise AccessError("invalid_link", 400)
    slot = AccessRequestEmailSlot.objects.select_for_update().get(
        pk=verification.request.email_hash
    )
    item = AccessRequest.objects.select_for_update().get(pk=verification.request_id)
    verification = AccessRequestVerification.objects.select_for_update().get(pk=verification.pk)
    if (
        slot.active_request_id != item.pk
        or item.status != "awaiting_verification"
        or verification.consumed_at
        or verification.revoked_at
        or verification.expires_at <= clock.now()
        or verification.payload_hash != item.payload_hash
    ):
        raise AccessError("invalid_link", 400)
    private = unseal("submission", item.encrypted_payload)
    if User.objects.filter(email__iexact=private["email"]).exists():
        raise AccessError("invalid_link", 400)
    if fingerprint("submission", private) != item.payload_hash:
        raise AccessError("invalid_link", 400)
    verification.consumed_at = clock.now()
    verification.save(update_fields=["consumed_at"])
    item.status, item.verified_at = "pending_review", clock.now()
    item.revision += 1
    item.save(update_fields=["status", "verified_at", "revision"])
    publish_access_request_notice(
        event_id=item.notice_event_id, request_id=item.pk, recipients=review_recipients(item.pk)
    )


def decision_result(item):
    return {
        "id": str(item.pk),
        "revision": item.revision,
        "status": item.status,
        "decided_at": item.decided_at.isoformat(),
        "approved_area_ids": [
            str(pk)
            for pk in item.requested_area_rows.filter(approved=True)
            .order_by("area_id")
            .values_list("area_id", flat=True)
        ],
        "approved_user_id": str(item.approved_user_id) if item.approved_user_id else None,
    }


@transaction.atomic
def decide(context, resource_id, data, *, approve):
    lock_scopes([])
    actor = resolve_actor(context, for_update=True)
    if actor.archived_at is not None:
        raise AccessError("not_found", 404)
    admission_lock()
    item = visible_requests(actor).select_for_update().filter(pk=identifier(resource_id)).first()
    if item is None:
        raise AccessError("not_found", 404)
    request_id = identifier(data["request_id"])
    reason = text(data.get("reason", ""), required=False, multiline=True)
    expected = data["expected_revision"]
    if type(expected) is not int or not 1 <= expected <= 2147483647:
        raise AccessError("validation_error", 400)
    assignments = assignment_input(data["area_assignments"]) if approve else None
    if assignments is not None and (
        not 1 <= len(assignments) <= 2
        or set(assignments) - set(item.requested_area_rows.values_list("area_id", flat=True))
    ):
        raise AccessError("validation_error", 400)
    operation = "decideAccessRequest"
    payload = {
        "id": str(item.pk),
        "epoch": context.session_epoch,
        "approve": approve,
        "expected_revision": expected,
        "reason": reason,
        "assignments": data.get("area_assignments"),
    }
    previous = previous_receipt(actor.pk, operation, request_id, payload)
    if previous:
        return previous
    if item.status != "pending_review" or item.revision != expected:
        raise AccessError("conflict", 409)
    private = unseal("submission", item.encrypted_payload)
    if approve:
        if User.objects.filter(email__iexact=private["email"]).exists():
            raise AccessError("conflict", 409)

        def approved_delivery(*args, **kwargs):
            return deliver(*args, **kwargs, access_request_approved=True)

        account = create_account(
            context,
            email=private["email"],
            first_name=private["first_name"],
            last_name=private["last_name"],
            area_assignments=data["area_assignments"],
            delivery=approved_delivery,
        )
        item.approved_user = account
        item.requested_area_rows.filter(area_id__in=assignments).update(approved=True)
    item.status = "approved" if approve else "rejected"
    item.decided_by = actor
    item.decided_at = clock.now()
    item.encrypted_decision = seal("decision", {"reason": reason})
    item.revision += 1
    item.save(
        update_fields=[
            "status",
            "decided_by",
            "decided_at",
            "encrypted_decision",
            "revision",
            "approved_user",
        ]
    )
    result = decision_result(item)
    event(
        context.audit(actor),
        "access_request.approve" if approve else "access_request.reject",
        details={"access_request_id": str(item.pk), "revision": item.revision},
    )
    record_receipt(actor.pk, operation, request_id, payload, result)
    return result
