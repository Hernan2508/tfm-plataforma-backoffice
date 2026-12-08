"""Bounded accountless input, purpose-separated fingerprints and admission."""

import hashlib
import hmac
import json
import re

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import connection

from .errors import AccessError
from .mail import encrypted, payload_cipher
from .validation import bounded_text, identifier, identity_names

ACCEPTED = {"status": "accepted"}


def fingerprint(kind, value):
    raw = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hmac.new(
        settings.SECRET_KEY.encode(),
        ("access-request-v1:" + kind + ":" + raw).encode(),
        hashlib.sha256,
    ).hexdigest()


def seal(kind, value):
    return encrypted({"version": 1, "purpose": "access-request:" + kind, "value": value})


def unseal(kind, value):
    decoded = json.loads(payload_cipher().decrypt(bytes(value)))
    if decoded.get("version") != 1 or decoded.get("purpose") != "access-request:" + kind:
        raise ValueError("Invalid private payload")
    return decoded["value"]


def text(value, maximum=500, *, required=True, multiline=False):
    result = bounded_text(value, maximum, required=required)
    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]" if multiline else r"[\x00-\x1f\x7f]", result):
        raise AccessError("validation_error", 400)
    return result


def email_input(value):
    value = text(value, 254).lower()
    try:
        validate_email(value)
    except ValidationError:
        raise AccessError("validation_error", 400) from None
    return value


def submission_input(data):
    if set(data) != {"request_id", "first_name", "last_name", "email", "area_codes", "reason"}:
        raise AccessError("validation_error", 400)
    names = identity_names(text(data["first_name"], 150), text(data["last_name"], 150))
    codes = data["area_codes"]
    if (
        not isinstance(codes, list)
        or not 1 <= len(codes) <= 2
        or any(type(c) is not str or c not in {"COM", "STC"} for c in codes)
        or len(set(codes)) != len(codes)
    ):
        raise AccessError("validation_error", 400)
    return identifier(data["request_id"]), {
        "first_name": names["first_name"],
        "last_name": names["last_name"],
        "email": email_input(data["email"]),
        "area_codes": sorted(codes),
        "reason": text(data["reason"], multiline=True),
    }


def admission_lock():
    # Independent finite serialization for slots, capacities and verification transitions.
    # It is never held across SMTP; callers already own a short transaction.
    with connection.cursor() as cursor:
        if connection.vendor == "postgresql":
            cursor.execute("SET LOCAL lock_timeout = '1s'")
            cursor.execute("SET LOCAL statement_timeout = '2s'")
            cursor.execute("SELECT pg_advisory_xact_lock(%s)", [739214683])
