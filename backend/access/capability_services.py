"""Capability grants and revocations under current scoped delegation authority."""

from django.db import transaction
from django.db.models import F, Q

from . import clock
from .audit import audited_operation, event
from .authorization import grants, lock_scopes, protect_last, require
from .configuration_policy import require_permission_target, require_supervisor_permission_ceiling
from .context import resolve_actor
from .errors import AccessError
from .models import Grant, Master, User
from .queries import visible_scopes
from .session_services import revoke_sessions
from .tokens import invalidate_links
from .validation import capability_name, delegation_flag, identifier, optional_reason


@audited_operation("grantCapability")
def grant_capability(
    context, *, user_id, scope_id, resource_id, capability, delegable, reason=None
):
    user_id = identifier(user_id)
    scope_id = identifier(scope_id)
    resource_id = identifier(resource_id, optional=True)
    capability = capability_name(capability)
    delegable = delegation_flag(delegable)
    reason = optional_reason(reason)
    with transaction.atomic():
        lock_scopes([scope_id])
        actor = resolve_actor(context, for_update=True, invalid_code="permission_denied")
        require(actor, "capabilities.grant", scope_id)
        user = User.objects.select_for_update().filter(pk=user_id, scope_id=scope_id).first()
        if not user:
            raise AccessError("not_found", 404)
        require_permission_target(actor, user, scope_id, "capabilities.grant")
        require_supervisor_permission_ceiling(actor, user, scope_id, capability)
        if actor.pk == user.pk:
            raise AccessError("permission_denied", 403).identify_account(user)
        resource = resource_id
        is_master = capability.startswith("masters.")
        if (resource and not Master.objects.filter(pk=resource, scope_id=scope_id).exists()) or (
            bool(resource) != is_master
        ):
            raise AccessError("validation_error").identify_account(user)
        allowed = grants(actor).filter(scope_id=scope_id, capability=capability, delegable=True)
        allowed = (
            allowed.filter(Q(resource__isnull=True) | Q(resource_id=resource))
            if resource
            else allowed.filter(resource__isnull=True)
        )
        if not allowed.exists() or user.status == "inactive":
            raise AccessError("permission_denied", 403).identify_account(user)
        grant = Grant.objects.create(
            user=user,
            scope_id=scope_id,
            resource_id=resource,
            capability=capability,
            delegable=delegable,
            granted_by=actor,
            reason=reason,
        )
        User.objects.filter(pk=user.pk).update(access_revision=F("access_revision") + 1)
        revoke_sessions(user)
        invalidate_links(user)
        event(
            context.audit(actor),
            "capability.grant",
            user,
            scope=grant.scope,
            reason=reason,
            details={
                "grant_id": str(grant.pk),
                "capability": capability,
                "resource_id": str(resource) if resource else None,
                "delegable": delegable,
            },
        )
    return grant


@audited_operation("revokeCapability")
def revoke_capability(context, grant_id, reason=None):
    actor = resolve_actor(context)
    grant_id = identifier(grant_id)
    reason = optional_reason(reason)
    grant = Grant.objects.filter(
        pk=grant_id, scope_id__in=visible_scopes(actor, "capabilities.revoke")
    ).first()
    if not grant:
        raise AccessError("not_found", 404)
    with transaction.atomic():
        lock_scopes([grant.scope_id])
        try:
            actor = resolve_actor(context, for_update=True, invalid_code="permission_denied")
            require(actor, "capabilities.revoke", grant.scope_id, hidden=True)
        except AccessError as error:
            raise error.identify_account(grant.user)
        if actor.pk == grant.user_id:
            raise AccessError("permission_denied", 403).identify_account(grant.user)
        grant = Grant.objects.select_for_update().select_related("user").get(pk=grant_id)
        require_permission_target(actor, grant.user, grant.scope_id, "capabilities.revoke")
        require_supervisor_permission_ceiling(actor, grant.user, grant.scope_id, grant.capability)
        # Revocation is constrained to the same delegable set as granting.
        allowed = grants(actor).filter(
            scope=grant.scope, capability=grant.capability, delegable=True
        )
        allowed = (
            allowed.filter(Q(resource__isnull=True) | Q(resource_id=grant.resource_id))
            if grant.resource_id
            else allowed.filter(resource__isnull=True)
        )
        if not allowed.exists():
            raise AccessError("permission_denied", 403).identify_account(grant.user)
        try:
            protect_last(grant.user, [grant.scope_id], grant)
        except AccessError as error:
            raise error.identify_account(grant.user)
        if not grant.revoked_at:
            grant.revoked_at, grant.revoked_by = clock.now(), actor
            grant.save(update_fields=["revoked_at", "revoked_by"])
            User.objects.filter(pk=grant.user_id).update(access_revision=F("access_revision") + 1)
            revoke_sessions(grant.user)
            invalidate_links(grant.user)
            event(
                context.audit(actor),
                "capability.revoke",
                grant.user,
                scope=grant.scope,
                reason=reason,
                details={
                    "grant_id": str(grant.pk),
                    "capability": grant.capability,
                    "resource_id": str(grant.resource_id) if grant.resource_id else None,
                    "delegable": grant.delegable,
                },
            )
    return None
