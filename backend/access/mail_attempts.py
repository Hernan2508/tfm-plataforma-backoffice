"""Shared finite delivery attempt state; target validity stays in each outbox adapter."""

from datetime import timedelta

from django.db import transaction

from . import clock


def persist_outcome(delivery, status, code=""):
    if status == "retry" and delivery.attempts >= 5:
        status = "failed"
    delivery.status, delivery.error_code = status, code
    if status == "retry":
        delivery.next_attempt_at = clock.now() + timedelta(
            seconds=min(300, 10 * 2**delivery.attempts)
        )
    if status in ("captured", "sent"):
        delivery.accepted_at = clock.now()
        delivery.encrypted_payload = b""
    delivery.save(
        update_fields=[
            "status",
            "error_code",
            "attempts",
            "next_attempt_at",
            "encrypted_payload",
            "attempt_started_at",
            "accepted_at",
        ]
    )


def claim_row(model, finish):
    """Persist attempt identity before any network operation; never reclaim sending."""
    with transaction.atomic():
        stranded = (
            model.objects.select_for_update(skip_locked=True)
            .filter(status="sending", attempt_started_at__lte=clock.now() - timedelta(minutes=5))
            .first()
        )
        if stranded is not None:
            finish(stranded, "uncertain", "worker_interrupted")
            return None, True
        delivery = (
            model.objects.select_for_update(skip_locked=True)
            .filter(status__in=["pending", "retry"], next_attempt_at__lte=clock.now())
            .order_by("created_at", "pk")
            .first()
        )
        if delivery is None:
            return None, False
        if delivery.transport not in {"capture", "gmail"}:
            finish(delivery, "blocked", "routing_mismatch")
            return None, True
        delivery.attempts += 1
        delivery.attempt_started_at = clock.now()
        delivery.status = "sending"
        delivery.save(update_fields=["status", "attempts", "attempt_started_at"])
        return {
            "pk": delivery.pk,
            "status": "sending",
            "attempts": delivery.attempts,
            "attempt_started_at": delivery.attempt_started_at,
            "transport": delivery.transport,
        }, True


def settle_row(model, finish, claim, status, code=""):
    with transaction.atomic():
        delivery = model.objects.select_for_update().filter(**claim).first()
        if delivery is None:
            return False
        finish(delivery, status, code)
        return True


def send_envelope(envelope, transport, gmail, capture):
    try:
        return gmail(envelope) if transport == "gmail" else capture(envelope)
    except Exception:
        return "uncertain", "worker_outcome_unknown"
