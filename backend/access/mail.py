"""Persisted routing and encrypted, versioned transactional mail; worker-only delivery."""

import base64
import hashlib
import hmac
import json
import smtplib
import socket

from cryptography.fernet import Fernet
from django.conf import settings
from django.core.mail import send_mail
from django.db import transaction

from . import clock
from .mail_attempts import claim_row, persist_outcome, send_envelope, settle_row
from .mail_content import render_message
from .mail_transports import send_gmail
from .models import AuditEvent, Link, MailDelivery, RecoveryRequest, User
from .tokens import issue_link


def payload_cipher():
    key = hmac.new(
        settings.SECRET_KEY.encode(), b"tfm-local-mail-payload-v1", hashlib.sha256
    ).digest()
    return Fernet(base64.urlsafe_b64encode(key))


def encrypted(value):
    return payload_cipher().encrypt(json.dumps(value, ensure_ascii=False).encode())


def route_for(email):
    return "capture" if email.lower().endswith(".test") else "gmail"


def deliver(
    user,
    purpose,
    token=None,
    correlation_id=None,
    *,
    transport=None,
    origin=None,
    access_request_approved=False,
):
    chosen = "capture" if user.email.endswith(".test") else (transport or "gmail")
    selected_origin = (
        origin
        if origin is not None
        else (settings.ACCESS_MAIL_LINK_ORIGIN if chosen == "gmail" else settings.PUBLIC_BASE_URL)
    )
    link = (
        Link.objects.filter(
            user=user, purpose=purpose, digest=hashlib.sha256(token.encode()).hexdigest()
        ).first()
        if token
        else None
    )
    blocked = ""
    if chosen == "gmail" and settings.ACCESS_MAIL_MODE != "gmail":
        blocked = "real_mail_disabled"
    elif chosen == "capture" and not user.email.endswith(".test"):
        blocked = "non_synthetic_recipient"
    elif token and link is None:
        blocked = "invalid_link"
    envelope = {
        "version": 1,
        "transport": chosen,
        "recipient": user.email,
        "sender": settings.ACCESS_GMAIL_SENDER
        if chosen == "gmail"
        else settings.DEFAULT_FROM_EMAIL,
        "origin": selected_origin,
        "purpose": purpose,
        "link_id": str(link.pk) if link else None,
    }
    if token is None or link is not None:
        ttl = (
            settings.POLICY["reset_ttl_seconds" if purpose == "reset" else "invitation_ttl_seconds"]
            if token
            else None
        )
        envelope.update(
            render_message(
                purpose,
                selected_origin,
                token,
                link.expires_at if link else None,
                ttl,
                display_name=user.display_name,
                access_request_approved=access_request_approved,
            )
        )
    kwargs = {
        "user": user,
        "purpose": purpose,
        "transport": chosen,
        "status": "blocked" if blocked else "pending",
        "error_code": blocked,
        "encrypted_payload": encrypted(envelope),
    }
    if correlation_id:
        kwargs["correlation_id"] = correlation_id
    return MailDelivery.objects.create(**kwargs)


def queue_recovery(context, email):
    chosen = route_for(email)
    origin = settings.ACCESS_MAIL_LINK_ORIGIN if chosen == "gmail" else settings.PUBLIC_BASE_URL
    return RecoveryRequest.objects.create(
        encrypted_email=encrypted({"version": 1, "email": email, "origin": origin}),
        transport=chosen,
        actor_id=context.actor_id,
        correlation_id=context.correlation_id,
    )


def process_recovery_once():
    with transaction.atomic():
        item = (
            RecoveryRequest.objects.select_for_update(skip_locked=True)
            .filter(status="pending")
            .order_by("created_at")
            .first()
        )
        if item is None:
            return False
        user, outcome = None, "ignored"
        try:
            decoded = payload_cipher().decrypt(bytes(item.encrypted_email)).decode()
            if item.transport == "capture" and not decoded.startswith("{"):
                email, origin = decoded, settings.PUBLIC_BASE_URL
            else:
                value = json.loads(decoded)
                if value.get("version") != 1:
                    raise ValueError
                email, origin = value["email"], value["origin"]
            allowed = (item.transport == "capture" and email.endswith(".test")) or (
                item.transport == "gmail"
                and not email.endswith(".test")
                and settings.ACCESS_MAIL_MODE == "gmail"
                and settings.ACCESS_MAIL_WORKER
                and origin == settings.ACCESS_MAIL_LINK_ORIGIN
            )
        except Exception:
            # No body, destination, token or exception details enter diagnostics.
            item.status, outcome = "failed", "payload_unavailable"
        else:
            if allowed:
                user = User.objects.select_for_update().filter(email=email).first()
                if user is not None and user.status == "active" and user.archived_at is None:
                    token = issue_link(user, "reset")
                    deliver(
                        user,
                        "reset",
                        token,
                        item.correlation_id,
                        transport=item.transport,
                        origin=origin,
                    )
                    outcome = "queued"
            item.status = "processed" if allowed else "blocked"
        item.encrypted_email = b""
        item.processed_at = clock.now()
        item.save(update_fields=["status", "encrypted_email", "processed_at"])
        AuditEvent.objects.create(
            actor=item.actor,
            account=user,
            scope=user.scope if user else None,
            action="password_reset.resolve",
            outcome=outcome,
            correlation_id=item.correlation_id,
        )
        return True


def envelope_for(delivery):
    decoded = payload_cipher().decrypt(bytes(delivery.encrypted_payload)).decode()
    if delivery.transport == "capture" and not decoded.startswith("{"):
        return {
            "legacy": True,
            "subject": "Acceso plataforma local TFM",
            "text": decoded,
            "html": None,
        }
    value = json.loads(decoded)
    if (
        value.get("version") != 1
        or value.get("transport") != delivery.transport
        or value.get("purpose") != delivery.purpose
        or value.get("recipient") != delivery.user.email
    ):
        raise ValueError
    return value


def validity_error(delivery, envelope):
    user = delivery.user
    if user.archived_at is not None or user.status != (
        "pending" if delivery.purpose == "invitation" else "active"
    ):
        return "account_not_eligible"
    if envelope.get("legacy"):
        return (
            ""
            if delivery.transport == "capture" and user.email.endswith(".test")
            else "legacy_transport_blocked"
        )
    if delivery.transport == "gmail":
        if (
            settings.ACCESS_MAIL_MODE != "gmail"
            or not settings.ACCESS_MAIL_WORKER
            or not settings.GMAIL_APP_PASSWORD
        ):
            return "transport_disabled"
        if (
            user.email.endswith(".test")
            or envelope.get("sender") != settings.ACCESS_GMAIL_SENDER
            or envelope.get("origin") != settings.ACCESS_MAIL_LINK_ORIGIN
        ):
            return "routing_mismatch"
    elif not user.email.endswith(".test") or envelope.get("sender") != settings.DEFAULT_FROM_EMAIL:
        return "non_synthetic_recipient"
    if delivery.purpose in ("reset", "invitation"):
        link = (
            Link.objects.select_for_update()
            .filter(pk=envelope.get("link_id"), user=user, purpose=delivery.purpose)
            .first()
        )
        if link is None or link.consumed_at is not None:
            return "link_invalidated"
        if link.expires_at <= clock.now():
            return "link_expired"
    return ""


def finish(delivery, status, code=""):
    persist_outcome(delivery, status, code)
    AuditEvent.objects.create(
        account=delivery.user,
        scope=delivery.user.scope,
        action="mail." + delivery.purpose,
        outcome=delivery.status,
        correlation_id=delivery.correlation_id,
    )


def claim_delivery():
    return claim_row(MailDelivery, finish)


def snapshot_claim(claim):
    """Recheck revocation and routing in a short transaction immediately before SMTP."""
    with transaction.atomic():
        delivery = MailDelivery.objects.select_for_update().filter(**claim).first()
        if delivery is None:
            return None
        delivery.user = User.objects.select_for_update().get(pk=delivery.user_id)
        try:
            envelope = envelope_for(delivery)
            code = validity_error(delivery, envelope)
        except Exception:
            code = "payload_unavailable"
        if code:
            finish(delivery, "blocked", code)
            return None
        if envelope.get("legacy"):
            envelope = {**envelope, "recipient": delivery.user.email}
        return envelope


def send_capture(envelope):
    try:
        count = send_mail(
            envelope["subject"],
            envelope["text"],
            settings.DEFAULT_FROM_EMAIL,
            [envelope["recipient"]],
            fail_silently=False,
            html_message=envelope.get("html"),
        )
        return ("captured", "") if count == 1 else ("failed", "smtp_not_accepted")
    except (ConnectionRefusedError, socket.gaierror):
        # Explicit connect/DNS failures precede DATA; other IO errors may be ambiguous.
        return "retry", "smtp_unavailable"
    except smtplib.SMTPDataError as error:
        return (
            ("retry", "smtp_data_rejected")
            if 400 <= error.smtp_code < 500
            else ("failed", "smtp_data_rejected")
        )
    except (smtplib.SMTPRecipientsRefused, smtplib.SMTPSenderRefused):
        return "failed", "smtp_recipient_rejected"
    except Exception:
        return "uncertain", "worker_outcome_unknown"


def finish_claim(claim, status, code=""):
    return settle_row(MailDelivery, finish, claim, status, code)


def process_mail_once():
    if transaction.get_connection().in_atomic_block:
        raise RuntimeError("Mail worker must run outside application transactions")
    from .access_request_mail import process_once as process_access_request_mail

    verification_processed = process_access_request_mail()
    recovery_processed = process_recovery_once()
    claim, processed = claim_delivery()
    if claim is None:
        return processed or recovery_processed or verification_processed
    envelope = snapshot_claim(claim)
    if envelope is None:
        return True
    # No transaction/row locks across SMTP. A revocation after preflight may invalidate
    # the link before receipt; it never extends validity or authorizes a replay.
    status, code = send_envelope(envelope, claim["transport"], send_gmail, send_capture)
    finish_claim(claim, status, code)
    return True
