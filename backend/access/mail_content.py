"""Readable local templates with escaped identity and exact expiry in Lima."""

from functools import lru_cache
from pathlib import Path
from urllib.parse import quote
from zoneinfo import ZoneInfo

from django.template import Context, Engine

MONTHS = (
    "enero",
    "febrero",
    "marzo",
    "abril",
    "mayo",
    "junio",
    "julio",
    "agosto",
    "septiembre",
    "octubre",
    "noviembre",
    "diciembre",
)


@lru_cache(maxsize=1)
def template_engine():
    return Engine(dirs=[str(Path(__file__).resolve().parent / "templates")], autoescape=True)


def duration(seconds):
    hours, remaining = divmod(seconds, 3600)
    minutes, seconds = divmod(remaining, 60)
    parts = [
        f"{value} {singular if value == 1 else plural}"
        for value, singular, plural in (
            (hours, "hora", "horas"),
            (minutes, "minuto", "minutos"),
            (seconds, "segundo", "segundos"),
        )
        if value
    ]
    return ", ".join(parts)


def render_message(
    purpose,
    origin,
    token=None,
    expires_at=None,
    ttl_seconds=None,
    *,
    display_name="",
    access_request_approved=False,
):
    title = {
        "invitation": "Activa tu cuenta",
        "access_request_verify": "Confirma tu correo",
        "reset": "Restablece tu contraseña",
        "password_changed": "Contraseña actualizada",
    }[purpose]
    data = {
        "title": title,
        "display_name": display_name,
        "url": None,
        "access_request_approved": access_request_approved and purpose == "invitation",
    }
    if token is not None:
        route = {
            "invitation": "/invitations/accept",
            "reset": "/password-reset/confirm",
            "access_request_verify": "/access-requests/confirm",
        }[purpose]
        local = expires_at.astimezone(ZoneInfo("America/Lima"))
        data.update(
            url=origin + route + "#token=" + quote(token, safe=""),
            expiry=f"{local.day} de {MONTHS[local.month - 1]} de {local.year} a las {local:%H:%M:%S} (hora de Lima)",
            duration=duration(ttl_seconds),
            private=origin.endswith(".ts.net"),
        )
    engine = template_engine()
    return {
        "subject": title + " · BIGIC Integratel",
        "text": engine.get_template("mail/account.txt").render(Context(data, autoescape=False)),
        "html": engine.get_template("mail/account.html").render(Context(data, autoescape=True)),
    }
