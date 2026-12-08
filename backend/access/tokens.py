"""Password validation and purpose-bound single-use account links."""

import hashlib
import secrets
import string
from datetime import timedelta

from django.conf import settings
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError

from . import clock
from .errors import AccessError
from .models import Link

PASSWORD_CLASSES = {
    "uppercase": string.ascii_uppercase,
    "digit": string.digits,
    "special": string.punctuation,
}


def password_policy():
    """Public subset only; lengths count code points and passwords are never normalized."""
    return {
        "min_length": settings.POLICY["password_min_length"],
        "max_length": settings.POLICY["password_max_length"],
        "required_classes": list(PASSWORD_CLASSES),
    }


def invalidate_links(user):
    Link.objects.filter(user=user, consumed_at__isnull=True).update(consumed_at=clock.now())


def validate_new_password(user, data):
    password = data["new_password"]
    if (
        password != data["new_password_confirm"]
        or not settings.POLICY["password_min_length"]
        <= len(password)
        <= settings.POLICY["password_max_length"]
    ):
        raise AccessError(
            "validation_error", 400, "Revisa la longitud y confirmación de la contraseña."
        )
    if not all(any(char in group for char in password) for group in PASSWORD_CLASSES.values()):
        raise AccessError(
            "validation_error",
            400,
            "Incluye una mayúscula A–Z, un número 0–9 y un carácter especial ASCII.",
        )
    try:
        validate_password(password, user)
    except ValidationError:
        raise AccessError(
            "validation_error", 400, "La contraseña no cumple los validadores configurados."
        )
    return password


def issue_link(user, purpose):
    invalidate_links(user)
    token = secrets.token_urlsafe(48)
    Link.objects.create(
        user=user,
        purpose=purpose,
        digest=hashlib.sha256(token.encode()).hexdigest(),
        expires_at=clock.now()
        + timedelta(
            seconds=settings.POLICY[
                "reset_ttl_seconds" if purpose == "reset" else "invitation_ttl_seconds"
            ]
        ),
    )
    return token
