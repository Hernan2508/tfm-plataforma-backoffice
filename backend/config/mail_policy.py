"""Fail-closed mail policy; only a Gmail worker reads the mounted credential."""

import re
from pathlib import Path

from django.core.exceptions import ImproperlyConfigured

from .origin_policy import PRIVATE_ORIGIN

GMAIL_SECRET_PATH = "/run/secrets/gmail_app_password"


def read_app_password(path):
    try:
        file = Path(path)
        if not file.is_file() or file.stat().st_size > 4096:
            raise ValueError
        value = file.read_text(encoding="utf-8").strip().replace(" ", "")
        if len(value) != 16 or not value.isascii() or not value.isalnum():
            raise ValueError
        return value
    except (OSError, UnicodeError, ValueError):
        raise ImproperlyConfigured(
            "La credencial Gmail montada no está disponible o no es válida"
        ) from None


def mail_configuration(environment):
    mode = environment.get("ACCESS_MAIL_MODE", "capture")
    worker = environment.get("ACCESS_MAIL_WORKER", "false")
    origin = environment.get("ACCESS_MAIL_LINK_ORIGIN", "")
    if mode not in ("capture", "gmail") or worker not in ("false", "true"):
        raise ImproperlyConfigured("ACCESS_MAIL_MODE/ACCESS_MAIL_WORKER no válidos")
    if (mode == "gmail" or origin) and PRIVATE_ORIGIN.fullmatch(origin) is None:
        raise ImproperlyConfigured(
            "ACCESS_MAIL_LINK_ORIGIN requiere el origen HTTPS privado canónico"
        )
    private = environment.get("ACCESS_PRIVATE_HTTPS_ORIGIN", "")
    if mode == "gmail" and private and origin != private:
        raise ImproperlyConfigured("El origen de correo y el privado deben coincidir")
    sender = environment.get("ACCESS_GMAIL_SENDER", "")
    if (mode == "gmail" or sender) and re.fullmatch(
        r"[a-z0-9](?:[a-z0-9._+%-]*[a-z0-9])?@gmail\.com", sender
    ) is None:
        raise ImproperlyConfigured("ACCESS_GMAIL_SENDER requiere una dirección Gmail canónica")
    path = environment.get("GMAIL_APP_PASSWORD_FILE", GMAIL_SECRET_PATH)
    password = None
    if mode == "gmail" and worker == "true":
        if path != GMAIL_SECRET_PATH:
            raise ImproperlyConfigured(
                "GMAIL_APP_PASSWORD_FILE debe ser el secreto montado acordado"
            )
        password = read_app_password(path)
    return mode, worker == "true", origin, sender, path, password
