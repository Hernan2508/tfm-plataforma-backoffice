"""Reusable domain validation derived from existing model bounds and local policy."""

import re
from uuid import UUID

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import validate_email

from .errors import AccessError
from .models import Grant, User


def bounded_text(value, maximum, *, required=True):
    if not isinstance(value, str):
        raise AccessError("validation_error")
    value = value.strip()
    if len(value) > maximum or (required and not value):
        raise AccessError("validation_error")
    return value


def account_email(value):
    value = bounded_text(value, User._meta.get_field("email").max_length).lower()
    try:
        validate_email(value)
    except ValidationError:
        raise AccessError("validation_error", 400, "Revisa el correo de la cuenta.")
    if not value.endswith(".test") and settings.ACCESS_MAIL_MODE != "gmail":
        raise AccessError("validation_error", 400, "Usa exclusivamente cuentas sintéticas .test.")
    return value


def display_name(value):
    return bounded_text(value, User._meta.get_field("display_name").max_length)


def identity_names(first_name, last_name):
    """Validate explicit names and stored identity; never split historical names."""
    try:
        first_name = bounded_text(first_name, User._meta.get_field("first_name").max_length)
        last_name = bounded_text(last_name, User._meta.get_field("last_name").max_length)
    except AccessError:
        raise AccessError(
            "validation_error", 400, "Completa nombres y apellidos, hasta 150 caracteres cada uno."
        )
    combined = first_name + " " + last_name
    if len(combined) > User._meta.get_field("display_name").max_length:
        raise AccessError(
            "validation_error", 400, "Nombres y apellidos juntos no pueden superar 150 caracteres."
        )
    return {"first_name": first_name, "last_name": last_name, "display_name": combined}


def profile_changes(changes):
    """Partial own profile; paired identity and nullable private attributes."""
    if (
        not isinstance(changes, dict)
        or not changes
        or changes.keys()
        - {"first_name", "last_name", "age", "city", "phone", "extension", "job_title"}
    ):
        raise AccessError(
            "validation_error", 400, "Envía nombres y apellidos juntos y sólo campos de perfil."
        )
    values = {}
    if {"first_name", "last_name"} & changes.keys():
        if not {"first_name", "last_name"} <= changes.keys():
            raise AccessError("validation_error", 400, "Envía nombres y apellidos juntos.")
        values = identity_names(changes["first_name"], changes["last_name"])
    for key, value in changes.items():
        if isinstance(value, str) and re.search(r"[\x00-\x1f\x7f]", value):
            raise AccessError("validation_error", 400, "El texto contiene caracteres no admitidos.")
        if key in ("phone", "extension", "job_title"):
            values[key] = (
                bounded_text(value, User._meta.get_field(key).max_length)
                if value is not None
                else None
            )
            if (
                key == "phone"
                and value is not None
                and (
                    not re.fullmatch(r"\+?[0-9() -]+", values[key])
                    or not 7 <= sum(char.isdigit() for char in values[key]) <= 15
                )
            ):
                raise AccessError("validation_error", 400, "Revisa el formato del teléfono.")
    if "age" in changes:
        age = changes["age"]
        if age is not None and (type(age) is not int or not 0 <= age <= 120):
            raise AccessError(
                "validation_error", 400, "La edad debe ser un entero entre 0 y 120 o null."
            )
        values["age"] = age
    if "city" in changes:
        city = changes["city"]
        if isinstance(city, str) and "\x00" in city:
            raise AccessError(
                "validation_error", 400, "La ciudad contiene un carácter no admitido."
            )
        values["city"] = (
            bounded_text(city, User._meta.get_field("city").max_length)
            if city is not None
            else None
        )
    return values


def operation_reason(value):
    return bounded_text(value, Grant._meta.get_field("reason").max_length)


def optional_reason(value=None):
    return "" if value is None else bounded_text(value, 500, required=False)


def identifier(value, *, optional=False):
    if value is None and optional:
        return None
    if isinstance(value, UUID):
        return value
    if not isinstance(value, str):
        raise AccessError("validation_error")
    try:
        return UUID(value)
    except ValueError:
        raise AccessError("validation_error")


def capability_name(value):
    if not isinstance(value, str) or value not in settings.POLICY["capabilities"]:
        raise AccessError("validation_error")
    return value


def delegation_flag(value):
    if type(value) is not bool:
        raise AccessError("validation_error")
    return value


# All URL list adapters cap page_size at100. Keep LIMIT/OFFSET within signed BIGINT.
MAX_PAGE_NUMBER = (2**63 - 1) // 100


def page_number(raw):
    """Reject oversized decimal text before int conversion or ORM pagination."""
    if not isinstance(raw, str) or len(raw) > len(str(MAX_PAGE_NUMBER)):
        raise AccessError("validation_error")
    try:
        value = int(raw)
    except ValueError:
        raise AccessError("validation_error") from None
    if not 1 <= value <= MAX_PAGE_NUMBER:
        raise AccessError("validation_error")
    return value
