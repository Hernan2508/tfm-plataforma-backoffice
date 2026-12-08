"""Bounded changed-row requests and content-free persistent replay receipts."""

import json

from access.errors import AccessError
from access.validation import identifier

from .models import RowBatchReceipt
from .validation import fingerprint

MAX_BATCH_ROWS = 500
MAX_BATCH_BYTES = 2 * 1024 * 1024


def batch_request(data, *, staging=False):
    required = {"request_id", "expected_revision", "updates", "creates"}
    if staging:
        required.add("expected_draft_revision")
    if not isinstance(data, dict) or set(data) != required:
        raise AccessError("validation_error")
    for name in (
        ("expected_revision", "expected_draft_revision") if staging else ("expected_revision",)
    ):
        if type(data[name]) is not int or data[name] < 0:
            raise AccessError("validation_error")
    try:
        size = len(json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    except (TypeError, ValueError, UnicodeError):
        raise AccessError("validation_error") from None
    if size > MAX_BATCH_BYTES:
        raise AccessError("validation_error", 413)
    if any(not isinstance(data[name], list) for name in ("updates", "creates")):
        raise AccessError("validation_error")
    if not 1 <= len(data["updates"]) + len(data["creates"]) <= MAX_BATCH_ROWS:
        raise AccessError("validation_error")
    request_id = identifier(data["request_id"])
    seen = set()
    changes = {}
    for name in ("updates", "creates"):
        changes[name] = []
        for row in data[name]:
            if (
                not isinstance(row, dict)
                or set(row) != {"id", "values"}
                or not isinstance(row["values"], dict)
            ):
                raise AccessError("validation_error")
            row_id = identifier(row["id"])
            if row_id in seen:
                raise AccessError("validation_error")
            seen.add(row_id)
            changes[name].append((row_id, row["values"]))
    return request_id, changes


def receipt_result(actor, draft, preview, request_id, data):
    digest = fingerprint(
        {
            "actor": str(actor.pk),
            "draft": str(draft.pk),
            "preview": str(preview.pk) if preview else None,
            "body": data,
        }
    )
    previous = RowBatchReceipt.objects.filter(pk=request_id).first()
    if previous and (
        previous.actor_id != actor.pk
        or previous.draft_id != draft.pk
        or previous.preview_id != (preview.pk if preview else None)
        or previous.fingerprint != digest
    ):
        raise AccessError(
            "conflict", 409, "La solicitud ya se utilizó con otro contenido o destino."
        )
    return digest, previous.result if previous else None
