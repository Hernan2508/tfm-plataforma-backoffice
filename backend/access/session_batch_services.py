"""Signed, short-lived previews and atomic administrative session revocation."""

import hashlib
import json
from datetime import timedelta

from django.core import signing
from django.db import transaction

from . import clock
from .audit import audited_operation, event
from .authorization import grants, lock_scopes
from .configuration_policy import require_target
from .context import resolve_actor
from .errors import AccessError
from .models import LoginSession, Membership, SupervisorAssignment, User
from .own_security_services import live_session_keys, unique_ids
from .session_services import revoke_sessions

SALT = "configuration.session-batch.v1"


def batch_ids(context, data, confirm=False):
    expected = {"action", "user_ids", "token", "confirm"} if confirm else {"action", "user_ids"}
    if (
        set(data) != expected
        or data.get("action") != "revoke_sessions"
        or (confirm and data.get("confirm") is not True)
    ):
        raise AccessError("validation_error")
    ids = unique_ids(data.get("user_ids"))
    if context.actor_id in ids:
        raise AccessError("validation_error", 400, "Selecciona otras cuentas.")
    return ids


def plan(context, ids, *, write=False):
    if write:
        lock_scopes([])
        # The shared scope lock serializes authorization changes; user locks also block logins.
        list(
            User.objects.select_for_update().filter(pk__in=[context.actor_id, *ids]).order_by("pk")
        )
    actor = resolve_actor(context)
    targets = list(User.objects.filter(pk__in=ids).order_by("pk"))
    if len(targets) != len(ids):
        raise AccessError("not_found", 404)
    for target in targets:
        require_target(actor, target, "accounts.sessions.revoke")
        if target.archived_at is not None:
            raise AccessError("conflict", 409)
    records = list(
        LoginSession.objects.filter(user_id__in=ids, revoked_at__isnull=True).order_by("public_id")
    )
    live_keys = live_session_keys(records, {target.pk: target for target in targets})
    sessions = [
        (
            row.public_id,
            row.user_id,
            row.epoch,
            row.started_at,
            row.remember_me,
            row.remember_expires_at,
        )
        for row in records
    ]
    counts = {target.pk: 0 for target in targets}
    for row in records:
        if row.key in live_keys:
            counts[row.user_id] += 1
    state = {
        "actor": (actor.pk, actor.session_epoch, actor.status),
        "targets": [
            (
                target.pk,
                target.access_revision,
                target.session_epoch,
                target.scope_id,
                target.status,
                target.archived_at,
            )
            for target in targets
        ],
        "grants": list(
            grants(actor)
            .order_by("pk")
            .values_list("pk", "scope_id", "resource_id", "capability", "delegable")
        ),
        "memberships": list(
            Membership.objects.filter(user=actor, ended_at__isnull=True)
            .order_by("pk")
            .values_list("pk", "area_id", "role")
        ),
        "target_memberships": list(
            Membership.objects.filter(user_id__in=ids, ended_at__isnull=True)
            .order_by("pk")
            .values_list("pk", "user_id", "area_id", "role")
        ),
        "assignments": list(
            SupervisorAssignment.objects.filter(supervisor=actor, ended_at__isnull=True)
            .order_by("pk")
            .values_list("pk", "member_id", "area_id")
        ),
        "sessions": sessions,
    }
    digest = hashlib.sha256(
        json.dumps(state, default=str, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    return actor, targets, counts, digest


def preview(context, data):
    ids = batch_ids(context, data)
    actor, targets, counts, digest = plan(context, ids)
    # Recheck identity and all relevant state before issuing a read-only preview.
    if digest != plan(context, ids)[3]:
        raise AccessError("conflict", 409)
    token = signing.dumps(
        {
            "actor": str(actor.pk),
            "ids": [str(value) for value in ids],
            "action": "revoke_sessions",
            "state": digest,
        },
        salt=SALT,
    )
    return {
        "action": "revoke_sessions",
        "user_ids": [str(value) for value in ids],
        "token": token,
        "expires_at": clock.now() + timedelta(seconds=300),
        "targets": [
            {
                "user_id": str(target.pk),
                "display_name": target.display_name,
                "revision": target.access_revision,
                "active_sessions": counts[target.pk],
            }
            for target in targets
        ],
        "requested": len(ids),
        "sessions_to_revoke": sum(counts.values()),
    }


@audited_operation("confirmUserSessionsBatch")
@transaction.atomic
def confirm(context, data):
    ids = batch_ids(context, data, confirm=True)
    try:
        value = signing.loads(data.get("token", ""), salt=SALT, max_age=300)
    except (signing.BadSignature, TypeError, ValueError):
        raise AccessError("conflict", 409, "La previsualización ya no es válida.") from None
    actor, targets, counts, digest = plan(context, ids, write=True)
    if value != {
        "actor": str(actor.pk),
        "ids": [str(item) for item in ids],
        "action": "revoke_sessions",
        "state": digest,
    }:
        raise AccessError("conflict", 409, "El estado cambió; vuelve a previsualizar.")
    for target in targets:
        revoke_sessions(target)
        target.access_revision += 1
        target.save(update_fields=["access_revision"])
        event(
            context.audit(actor),
            "accounts.sessions.revoke",
            target,
            details={"revoked_sessions": counts[target.pk]},
        )
    return {
        "requested": len(ids),
        "processed": len(ids),
        "revoked_sessions": sum(counts.values()),
        "results": [
            {"user_id": str(target.pk), "revoked_sessions": counts[target.pk]} for target in targets
        ],
    }
