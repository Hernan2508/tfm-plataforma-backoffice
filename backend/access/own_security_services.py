"""Own-session metadata and atomic selective revocation, without exposing credentials."""

from datetime import timedelta

from django.conf import settings
from django.contrib.sessions.models import Session
from django.db import transaction
from django.db.models import Case, Exists, IntegerField, OuterRef, Q, Value, When

from . import clock
from .audit import audited_operation, event
from .context import resolve_actor
from .errors import AccessError
from .models import AuditEvent, LoginSession
from .session_limits import session_deadlines
from .validation import bounded_text, identifier

SECURITY_ACTIONS = (
    "login",
    "logout",
    "password.change",
    "reset.confirm",
    "invitation.confirm",
    "sessions.revoke",
    "accounts.sessions.revoke",
    "sessions.alias.update",
    "sessions.revoke_selected",
)


def unique_ids(values):
    if not isinstance(values, list) or not 1 <= len(values) <= 20:
        raise AccessError("validation_error")
    ids = [identifier(value) for value in values]
    if len(set(ids)) != len(ids):
        raise AccessError("validation_error")
    return sorted(ids, key=str)


def sessions(context, current_id=None):
    actor = resolve_actor(context)
    moment = clock.now()
    stored = Session.objects.filter(session_key=OuterRef("key"), expire_date__gt=moment)
    return (
        LoginSession.objects.filter(user=actor, epoch=actor.session_epoch, revoked_at__isnull=True)
        .filter(Exists(stored))
        .filter(
            Q(remember_me=True, remember_expires_at__gt=moment)
            | Q(
                remember_me=False,
                activity_at__gt=moment - timedelta(seconds=settings.POLICY["session_idle_seconds"]),
                started_at__gt=moment
                - timedelta(seconds=settings.POLICY["session_absolute_seconds"]),
            )
        )
        .annotate(
            _current_order=Case(
                When(public_id=identifier(current_id, optional=True), then=Value(0)),
                default=Value(1),
                output_field=IntegerField(),
            )
        )
    )


def security_events(context):
    actor = resolve_actor(context)
    return AuditEvent.objects.filter(account_id=actor.pk, action__in=SECURITY_ACTIONS)


def alias_text(value):
    if value is None:
        return None
    if not isinstance(value, str) or any(ord(char) < 32 or ord(char) == 127 for char in value):
        raise AccessError("validation_error")
    return bounded_text(value, 80)


def live_session_keys(records, users):
    moment = clock.now()
    stored = set(
        Session.objects.filter(
            session_key__in=[row.key for row in records], expire_date__gt=moment
        ).values_list("session_key", flat=True)
    )
    return {
        row.key
        for row in records
        if row.revoked_at is None
        and row.epoch == users[row.user_id].session_epoch
        and row.key in stored
        and moment < min(session_deadlines(row))
    }


@audited_operation("updateOwnSessionAlias")
@transaction.atomic
def rename(context, session_id, data):
    if set(data) != {"alias", "expected_alias"}:
        raise AccessError("validation_error")
    value = alias_text(data["alias"])
    alias_text(data["expected_alias"])
    actor = resolve_actor(context, for_update=True)
    session = (
        LoginSession.objects.select_for_update()
        .filter(user=actor, public_id=identifier(session_id))
        .first()
    )
    if session is None:
        raise AccessError("not_found", 404)
    if session.alias != data["expected_alias"]:
        raise AccessError("conflict", 409)
    if session.alias != value:
        session.alias = value
        session.save(update_fields=["alias"])
        event(
            context.audit(actor),
            "sessions.alias.update",
            actor,
            details={"session_id": str(session.public_id)},
        )
    return session


@audited_operation("revokeSelectedOwnSessions")
@transaction.atomic
def revoke_selected(context, current_id, data):
    if (
        set(data) != {"session_ids", "confirm", "include_current"}
        or data["confirm"] is not True
        or type(data["include_current"]) is not bool
    ):
        raise AccessError("validation_error")
    ids = unique_ids(data["session_ids"])
    actor = resolve_actor(context, for_update=True)
    selected = list(
        LoginSession.objects.select_for_update()
        .filter(user=actor, public_id__in=ids)
        .order_by("public_id")
    )
    if len(selected) != len(ids):
        raise AccessError("not_found", 404)
    current = identifier(current_id)
    if current in ids and not data["include_current"]:
        raise AccessError("conflict", 409, "Confirma el cierre de la sesión actual.")
    moment = clock.now()
    open_sessions = live_session_keys(selected, {actor.pk: actor})
    # Invalidate every selected registry entry as well as its Django session; replay reports closed.
    LoginSession.objects.filter(
        pk__in=[item.pk for item in selected], revoked_at__isnull=True
    ).update(revoked_at=moment)
    Session.objects.filter(session_key__in=[item.key for item in selected]).delete()
    result = {
        "requested": len(ids),
        "revoked": len(open_sessions),
        "already_closed": len(ids) - len(open_sessions),
        "current_revoked": current in ids,
    }
    event(
        context.audit(actor),
        "sessions.revoke_selected",
        actor,
        details={"session_ids": [str(value) for value in ids], **result},
    )
    return result
