"""Dedicated verification outbox; no provisional User or changes to legacy eligibility."""

from django.conf import settings
from django.db import transaction

from . import clock
from .access_request_rules import admission_lock, fingerprint, seal, unseal
from .mail import route_for, send_capture
from .mail_attempts import claim_row, persist_outcome, send_envelope, settle_row
from .mail_content import render_message
from .mail_transports import send_gmail
from .models import (
    AccessRequest,
    AccessRequestEmailSlot,
    AccessRequestMail,
    AccessRequestVerification,
    AuditEvent,
    User,
)


def enqueue(verification, email, token, correlation_id):
    transport = route_for(email)
    origin = settings.ACCESS_MAIL_LINK_ORIGIN if transport == "gmail" else settings.PUBLIC_BASE_URL
    envelope = {
        "version": 1,
        "purpose": "access_request_verify",
        "verification_id": str(verification.pk),
        "transport": transport,
        "recipient": email,
        "sender": settings.ACCESS_GMAIL_SENDER
        if transport == "gmail"
        else settings.DEFAULT_FROM_EMAIL,
        "origin": origin,
        **render_message(
            "access_request_verify",
            origin,
            token,
            verification.expires_at,
            max(1, int((verification.expires_at - clock.now()).total_seconds())),
        ),
    }
    return AccessRequestMail.objects.create(
        verification=verification,
        transport=transport,
        encrypted_payload=seal("mail", envelope),
        correlation_id=correlation_id,
    )


def finish(item, status, code=""):
    persist_outcome(item, status, code)
    # This is a system outcome, not an applicant/admin action or a synthetic identity.
    AuditEvent.objects.create(
        action="mail.access_request_verify", outcome=item.status, correlation_id=item.correlation_id
    )


def valid_envelope(item, verification, access_request):
    envelope = unseal("mail", item.encrypted_payload)
    private = unseal("submission", access_request.encrypted_payload)
    if (
        envelope.get("version") != 1
        or envelope.get("purpose") != "access_request_verify"
        or envelope.get("verification_id") != str(verification.pk)
        or envelope.get("transport") != item.transport
        or envelope.get("recipient") != private["email"]
        or fingerprint("submission", private) != access_request.payload_hash
        or verification.payload_hash != access_request.payload_hash
    ):
        return None, "payload_unavailable"
    if (
        access_request.status != "awaiting_verification"
        or verification.consumed_at
        or verification.revoked_at
    ):
        return None, "link_invalidated"
    if verification.expires_at <= clock.now() or access_request.expires_at <= clock.now():
        return None, "link_expired"
    if User.objects.filter(email__iexact=private["email"]).exists():
        return None, "account_not_eligible"
    if item.transport == "gmail":
        if (
            settings.ACCESS_MAIL_MODE != "gmail"
            or not settings.ACCESS_MAIL_WORKER
            or not settings.GMAIL_APP_PASSWORD
        ):
            return None, "transport_disabled"
        if (
            private["email"].endswith(".test")
            or envelope.get("sender") != settings.ACCESS_GMAIL_SENDER
            or envelope.get("origin") != settings.ACCESS_MAIL_LINK_ORIGIN
        ):
            return None, "routing_mismatch"
    elif (
        not private["email"].endswith(".test")
        or envelope.get("sender") != settings.DEFAULT_FROM_EMAIL
        or envelope.get("origin") != settings.PUBLIC_BASE_URL
    ):
        return None, "routing_mismatch"
    return envelope, ""


def snapshot_claim(claim):
    reference = (
        AccessRequestMail.objects.filter(**claim)
        .values("verification_id", "verification__request_id", "verification__request__email_hash")
        .first()
    )
    if reference is None:
        return None
    with transaction.atomic():
        admission_lock()
        slot = AccessRequestEmailSlot.objects.select_for_update().get(
            pk=reference["verification__request__email_hash"]
        )
        access_request = AccessRequest.objects.select_for_update().get(
            pk=reference["verification__request_id"]
        )
        verification = AccessRequestVerification.objects.select_for_update().get(
            pk=reference["verification_id"]
        )
        item = AccessRequestMail.objects.select_for_update().filter(**claim).first()
        if item is None:
            return None
        try:
            envelope, code = valid_envelope(item, verification, access_request)
            if slot.active_request_id != access_request.pk:
                code = "link_invalidated"
        except Exception:
            envelope, code = None, "payload_unavailable"
        if code:
            finish(item, "blocked", code)
            return None
        return envelope


def process_once():
    if transaction.get_connection().in_atomic_block:
        raise RuntimeError("Verification worker must run outside application transactions")
    claim, processed = claim_row(AccessRequestMail, finish)
    if claim is None:
        return processed
    envelope = snapshot_claim(claim)
    if envelope is not None:
        status, code = send_envelope(envelope, claim["transport"], send_gmail, send_capture)
        settle_row(AccessRequestMail, finish, claim, status, code)
    return True
