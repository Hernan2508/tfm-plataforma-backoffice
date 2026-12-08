"""Recovery requests, single-use link confirmation and password changes."""

import hashlib

from django.contrib.auth.hashers import check_password
from django.db import transaction

from . import clock
from .audit import event
from .context import resolve_actor
from .errors import AccessError
from .mail import queue_recovery
from .models import Link, User
from .session_services import revoke_sessions
from .tokens import invalidate_links, validate_new_password


def request_recovery(context, data):
    email = data["email"].strip().lower()
    with transaction.atomic():
        queue_recovery(context, email)
        event(context, "password_reset.request", outcome="accepted")


def confirm_link(context, data, purpose, *, delivery):
    digest = hashlib.sha256(data["token"].encode()).hexdigest()
    candidate = Link.objects.filter(digest=digest).first()
    if not candidate:
        event(context, purpose + ".confirm", outcome="denied")
        raise AccessError("invalid_link")
    with transaction.atomic():
        user = User.objects.select_for_update().get(pk=candidate.user_id)
        link = Link.objects.select_for_update().get(pk=candidate.pk)
        if (
            link.purpose != purpose
            or link.consumed_at
            or clock.now() >= link.expires_at
            or user.status != ("active" if purpose == "reset" else "pending")
        ):
            raise AccessError("invalid_link").identify_account(user)
        try:
            password = validate_new_password(user, data)
            if purpose == "reset" and check_password(password, user.password):
                raise AccessError(
                    "validation_error", 400, "Elige una contraseña distinta de la actual."
                )
        except AccessError as error:
            raise error.identify_account(user)
        user.set_password(password)
        user.status = "active"
        user.save()
        revoke_sessions(user)
        invalidate_links(user)
        event(context, purpose + ".confirm", user)
        if purpose == "reset":
            delivery(user, "password_changed", correlation_id=context.correlation_id)
    return None


def change_password(context, data, *, delivery):
    with transaction.atomic():
        user = resolve_actor(context, for_update=True)
        if not user.check_password(data["current_password"]):
            raise AccessError("validation_error", 400, "Contraseña actual no válida.")
        user.set_password(validate_new_password(user, data))
        user.save()
        revoke_sessions(user)
        invalidate_links(user)
        event(context.audit(user), "password.change", user)
        delivery(user, "password_changed", correlation_id=context.correlation_id)
    return None
