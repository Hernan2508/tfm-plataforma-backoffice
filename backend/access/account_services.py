"""Administrative account operations with shared authorization and locking."""

from contextlib import contextmanager

from django.db import transaction
from django.db.models import F

from notifications.services import publish_invitation_notice
from operations.public import previous_receipt, record_receipt

from . import clock
from .access_management_rules import grant_key, require_delta_authority
from .access_management_services import apply_permission_delta
from .audit import audited_operation, event
from .authorization import grants, lock_scopes, protect_last, require
from .configuration_policy import (
    require_area_admin,
    require_supervisor_permission_ceiling,
    require_target,
)
from .context import resolve_actor
from .errors import AccessError
from .invitation_rules import assignment_input, assignment_plan
from .models import Area, Membership, Scope, User
from .queries import get_account
from .session_services import revoke_sessions
from .tokens import invalidate_links, issue_link
from .validation import account_email, identifier, identity_names, operation_reason
from .validation import display_name as valid_display_name

_MISSING = object()


@audited_operation("createUser")
def create_account(
    context,
    *,
    email,
    delivery,
    request_id=None,
    scope_id=_MISSING,
    area_ids=_MISSING,
    area_assignments=_MISSING,
    display_name=_MISSING,
    first_name=_MISSING,
    last_name=_MISSING,
):
    email = account_email(email)
    selected_ids = None
    assignments = None
    if area_assignments is not _MISSING:
        if (
            scope_id is not _MISSING
            or area_ids is not _MISSING
            or display_name is not _MISSING
            or first_name is _MISSING
            or last_name is _MISSING
        ):
            raise AccessError("validation_error", 400)
        assignments = assignment_input(area_assignments)
        selected_ids = list(assignments)
    elif area_ids is not _MISSING:
        if (
            scope_id is not _MISSING
            or display_name is not _MISSING
            or first_name is _MISSING
            or last_name is _MISSING
            or not isinstance(area_ids, list)
            or not 1 <= len(area_ids) <= 100
        ):
            raise AccessError("validation_error", 400)
        selected_ids = [identifier(value) for value in area_ids]
        if len(set(selected_ids)) != len(selected_ids):
            raise AccessError("validation_error", 400)
    elif scope_id is _MISSING:
        raise AccessError("validation_error", 400)
    if first_name is not _MISSING or last_name is not _MISSING:
        if display_name is not _MISSING or first_name is _MISSING or last_name is _MISSING:
            raise AccessError(
                "validation_error",
                400,
                "Envía nombres y apellidos juntos, sin nombre independiente.",
            )
        identity = identity_names(first_name, last_name)
    else:
        identity = {"display_name": valid_display_name(display_name)}
    if selected_ids is None:
        scope_id = identifier(scope_id)
    with transaction.atomic():
        lock_scopes([] if selected_ids is not None else [scope_id])
        actor = resolve_actor(context, for_update=True)
        if selected_ids is not None:
            # Scope locks serialize organizational mutations; lock area rows in ID order.
            areas = list(
                Area.objects.select_for_update().filter(pk__in=selected_ids).order_by("id")
            )
            if len(areas) != len(selected_ids):
                raise AccessError("not_found", 404)
            for area in areas:
                require(actor, "accounts.create", area.scope_id)
                require_area_admin(actor, area.scope_id, "accounts.create")
            # Origin retains its administrative meaning; input order cannot change it.
            scope_id = min(areas, key=lambda area: (area.code, area.pk)).scope_id
        else:
            areas = list(Area.objects.filter(scope_id=scope_id))
        scope = Scope.objects.filter(pk=scope_id).first()
        if not scope:
            raise AccessError("not_found", 404)
        require(actor, "accounts.create", scope_id)
        require_area_admin(actor, scope_id, "accounts.create")
        plan = assignment_plan(actor, areas, assignments) if assignments is not None else {}
        receipt_payload = {
            "email": email,
            "identity": identity,
            "scope_id": str(scope_id),
            "areas": sorted(str(a.pk) for a in areas),
            "assignments": {str(k): [v[0], sorted(str(x) for x in v[1])] for k, v in plan.items()},
        }
        if request_id is not None:
            previous = previous_receipt(actor.pk, "createUser", request_id, receipt_payload)
            if previous:
                return get_account(context, identifier(previous["account_id"]), "accounts.read")
        account = User.objects.create_user(email=email, scope=scope, **identity)
        for area in areas:
            role, desired = plan.get(area.pk, (None, set()))
            membership = Membership.objects.create(
                user=account, area=area, role=role, created_by=actor
            )
            event(
                context.audit(actor),
                "membership.initialize",
                account,
                scope=area.scope,
                details={
                    "membership_id": str(membership.pk),
                    "area_id": str(area.pk),
                    "role": role,
                },
            )
            if assignments is not None:
                apply_permission_delta(
                    context,
                    actor,
                    account,
                    [],
                    desired,
                    area.scope_id,
                    "Alta por invitación con accesos explícitos.",
                )
        token = issue_link(account, "invitation")
        audit = event(context.audit(actor), "account.create", account)
        delivery(account, "invitation", token, context.correlation_id)
        publish_invitation_notice(context, event_id=audit.pk)
        if request_id is not None:
            record_receipt(
                actor.pk, "createUser", request_id, receipt_payload, {"account_id": str(account.pk)}
            )
    return account


@contextmanager
def account_mutation(
    context, account_id, capability, operation, reason="", *, update_identity=False
):
    account = get_account(context, account_id, capability)
    if account.pk == context.actor_id and operation in {
        "deactivateUser",
        "reactivateUser",
        "updateUser",
    }:
        raise AccessError("permission_denied", 403).identify_account(account)
    try:
        with transaction.atomic():
            lock_scopes([])
            actor = resolve_actor(context, for_update=True)
            account = User.objects.select_for_update().get(pk=account.pk)
            require(actor, capability, account.scope_id, hidden=True)
            require_target(actor, account, capability)
            scope_ids = list(grants(account).values_list("scope_id", flat=True)) + [
                account.scope_id
            ]
            if account.archived_at is not None and operation != "reactivateUser":
                raise AccessError("conflict", 409, "La cuenta está archivada.")
            if account.archived_at is not None and operation == "reactivateUser":
                from .access_management_rules import require_administrator

                require_administrator(actor, account.scope_id)
            before_status = account.status
            yield account, actor, scope_ids
            # Preserve epoch increments performed with F(), and the existing update timestamp.
            fields = ["display_name", "status", "password", "updated_at"]
            if operation == "reactivateUser":
                fields.extend(["archived_at", "archived_by"])
            if update_identity:
                fields.extend(["first_name", "last_name"])
            account.save(update_fields=fields)
            User.objects.filter(pk=account.pk).update(access_revision=F("access_revision") + 1)
            account.refresh_from_db(fields=["access_revision"])
            audit = event(
                context.audit(actor),
                "accounts.sessions.revoke" if operation == "revokeUserSessions" else operation,
                account,
                reason=reason,
                details={"before": {"status": before_status}, "after": {"status": account.status}}
                if before_status != account.status
                else None,
            )
            if operation in {"resendInvitation", "reactivateUser"}:
                publish_invitation_notice(context, event_id=audit.pk)
    except AccessError as error:
        raise error.identify_account(account)


@audited_operation("updateUser")
def update_account(context, account_id, **changes):
    paired = set(changes) == {"first_name", "last_name"}
    if paired:
        identity = identity_names(**changes)
    elif set(changes) == {"display_name"}:
        identity = {"display_name": valid_display_name(changes["display_name"])}
    else:
        raise AccessError(
            "validation_error",
            400,
            "Envía nombres y apellidos juntos o la variante histórica, sin mezclarlos.",
        )
    with account_mutation(
        context, account_id, "accounts.update", "updateUser", update_identity=paired
    ) as mutation:
        account, _, _ = mutation
        if not paired and account.first_name.strip() and account.last_name.strip():
            combined = account.first_name.strip() + " " + account.last_name.strip()
            if identity["display_name"] != combined:
                raise AccessError(
                    "validation_error",
                    400,
                    "Para cambiar la identidad, envía nombres y apellidos juntos.",
                )
        for field, value in identity.items():
            setattr(account, field, value)
    return account


@audited_operation("deactivateUser")
def deactivate_account(context, account_id, reason):
    reason = operation_reason(reason)
    with account_mutation(
        context, account_id, "accounts.deactivate", "deactivateUser", reason
    ) as mutation:
        account, actor, scope_ids = mutation
        if account.status == "inactive":
            raise AccessError("conflict", 409)
        for grant in grants(account):
            require_supervisor_permission_ceiling(actor, account, grant.scope_id, grant.capability)
            require_delta_authority(actor, grant.scope_id, grant_key(grant), revoke=True)
        protect_last(account, scope_ids)
        from .team_services import assignment_effects, close_assignments

        close_assignments(
            context,
            actor,
            assignment_effects(account, closing=True),
            exclude_revision_user=account.pk,
        )
        account.status = "inactive"
        revoke_sessions(account)
        invalidate_links(account)
        grants(account).update(revoked_at=clock.now(), revoked_by=actor)
    return account


@audited_operation("reactivateUser")
def reactivate_account(context, account_id, reason, *, delivery):
    reason = operation_reason(reason)
    with account_mutation(
        context, account_id, "accounts.reactivate", "reactivateUser", reason
    ) as mutation:
        account, actor, _ = mutation
        if account.status != "inactive":
            raise AccessError("conflict", 409)
        for grant in grants(account):
            require_supervisor_permission_ceiling(actor, account, grant.scope_id, grant.capability)
            require_delta_authority(actor, grant.scope_id, grant_key(grant), revoke=True)
        account.status = "pending"
        account.archived_at = None
        account.archived_by = None
        account.set_unusable_password()
        revoke_sessions(account)
        grants(account).update(revoked_at=clock.now(), revoked_by=actor)
        token = issue_link(account, "invitation")
        delivery(account, "invitation", token, context.correlation_id)
    return account


@audited_operation("revokeUserSessions")
def revoke_account_sessions(context, account_id, reason):
    reason = operation_reason(reason)
    with account_mutation(
        context, account_id, "accounts.sessions.revoke", "revokeUserSessions", reason
    ) as mutation:
        account, _, _ = mutation
        revoke_sessions(account)


@audited_operation("resendInvitation")
def resend_invitation(context, account_id, reason, *, delivery):
    reason = operation_reason(reason)
    with account_mutation(
        context, account_id, "accounts.create", "resendInvitation", reason
    ) as mutation:
        account, _, _ = mutation
        if account.status != "pending":
            raise AccessError("conflict", 409)
        token = issue_link(account, "invitation")
        delivery(account, "invitation", token, context.correlation_id)
    return account
