"""Public opaque idempotency receipts. Caller owns business transaction and actor lock."""

import hashlib
import hmac
import json

from django.conf import settings
from django.db import transaction

from access.errors import AccessError
from access.validation import identifier

from .models import IdempotencyReceipt


def fingerprint(payload):
    return hmac.new(
        settings.SECRET_KEY.encode(),
        json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode(),
        hashlib.sha256,
    ).hexdigest()


def previous_receipt(owner_id, operation, request_id, payload):
    if not transaction.get_connection().in_atomic_block:
        raise RuntimeError("Receipt requires a domain transaction")
    request_id = identifier(request_id)
    previous = IdempotencyReceipt.objects.filter(
        owner_id=owner_id, operation=operation, request_id=request_id
    ).first()
    if previous and previous.payload_hash != fingerprint(payload):
        raise AccessError("conflict", 409)
    return previous.result if previous else None


def record_receipt(owner_id, operation, request_id, payload, result):
    if not transaction.get_connection().in_atomic_block:
        raise RuntimeError("Receipt requires a domain transaction")
    IdempotencyReceipt.objects.create(
        owner_id=owner_id,
        operation=operation,
        request_id=identifier(request_id),
        payload_hash=fingerprint(payload),
        result=result,
    )
