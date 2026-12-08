"""Preview/hash/CAS confirmation of one user's explicit area access plan."""

from django.db import transaction

from maestras.public import has_current_responsibility

from . import clock
from .access_management_rules import (
    destination,
    grant_key,
    normalize_permissions,
    ordered,
    plan_hash,
    protect_final_administrators,
    require_administrator,
    require_delta_authority,
    revision,
)
from .area_access_rules import external_assignments, require_area_access, validate_final_permissions
from .audit import audited_operation, event
from .authorization import grants, lock_scopes, require
from .configuration_policy import (
    permission_mutator,
    require_supervisor_permission_ceiling,
    require_target,
    role_in,
)
from .context import resolve_actor
from .errors import AccessError
from .models import Area, Grant, Link, LoginSession, Membership, User
from .permission_catalog import catalog_resources, validate_catalog_permissions
from .session_services import revoke_sessions
from .team_services import assignment_effects, close_assignments
from .tokens import invalidate_links
from .validation import identifier, optional_reason


def target_access(context, user_id, *, write=False, capability="accounts.read"):
    if write:
        lock_scopes([])
    actor = resolve_actor(context, for_update=write)
    queryset = User.objects.select_for_update() if write else User.objects
    target = queryset.filter(pk=identifier(user_id)).first()
    if target is None:
        raise AccessError("not_found", 404)
    if target.pk == actor.pk:
        raise AccessError("permission_denied", 403)
    require_target(actor, target, capability)
    return actor, target


def organization_guard(target, *, moving=False, archive=False):
    current = list(
        Membership.objects.filter(user=target, ended_at__isnull=True)
        .select_related("area")
        .order_by("area_id", "id")
    )
    responsible = has_current_responsibility(target.pk)
    if (moving and len(current) > 1) or ((moving or archive) and responsible):
        raise AccessError(
            "conflict", 409, "Requiere revisión de membresías o reasignación de responsabilidad."
        )
    if moving and current and current[0].area.scope_id != target.scope_id:
        raise AccessError("conflict", 409, "Área principal y membresía incoherentes.")
    return current, responsible


def build_plan(context, user_id, data, *, write=False):
    mode = data.get("mode", "organization")
    if mode not in ("organization", "permissions", "area_access"):
        raise AccessError("validation_error")
    actor, target = target_access(
        context,
        user_id,
        write=write,
        capability="accounts.read" if mode in {"permissions", "area_access"} else "accounts.update",
    )
    revision(target.access_revision, data.get("expected_revision"))
    if target.archived_at is not None or target.status == "inactive":
        raise AccessError("conflict", 409, "La cuenta no está disponible para gestión de accesos.")
    if mode == "permissions":
        require_target(actor, target, "capabilities.read")
        if not permission_mutator(
            role_in(actor, target.scope_id), target.scope_id, list(grants(actor))
        ):
            raise AccessError("permission_denied", 403)
        if "area_id" in data or "role" in data:
            raise AccessError("validation_error")
        area = Area.objects.filter(scope_id=target.scope_id).first()
        if area is None:
            raise AccessError("conflict", 409)
        role = role_in(target, target.scope_id)
        reason = optional_reason(data.get("reason"))
    elif mode == "area_access":
        area, reason = destination(data)
        require_area_access(actor, target, area)
        role = data["role"]
    else:
        require_administrator(actor, target.scope_id)
        area, reason = destination(data)
        require_administrator(actor, area.scope_id)
        role = data["role"]
        require(actor, "accounts.update", target.scope_id, hidden=True)
        require(actor, "accounts.update", area.scope_id, hidden=True)
    moving = mode != "area_access" and target.scope_id != area.scope_id
    memberships, responsible = organization_guard(target, moving=moving)
    current = list(grants(target).order_by("id"))
    if moving and any(grant.scope_id != target.scope_id for grant in current):
        raise AccessError(
            "conflict", 409, "Hay accesos de otros ámbitos; requiere revisión específica."
        )
    desired = normalize_permissions(data.get("permissions"), area)
    affected_scopes = {area.scope_id} if mode == "area_access" else {target.scope_id, area.scope_id}
    affected = [grant for grant in current if grant.scope_id in affected_scopes]
    catalog = []
    if not moving:
        catalog = catalog_resources([area.scope_id])
        validate_catalog_permissions(affected, desired, catalog, strict=mode == "area_access")
    unchanged = {grant_key(grant) for grant in affected if grant.scope_id == area.scope_id}
    remove = [grant for grant in affected if moving or grant_key(grant) not in desired]
    add = desired - unchanged if not moving else desired
    for grant in remove:
        if mode != "area_access":
            require_supervisor_permission_ceiling(actor, target, grant.scope_id, grant.capability)
        require_delta_authority(actor, grant.scope_id, grant_key(grant), revoke=True)
    for key in add:
        if mode != "area_access":
            require_supervisor_permission_ceiling(actor, target, area.scope_id, key[0])
        require_delta_authority(actor, area.scope_id, key)
    role_scope_id = area.scope_id if mode == "area_access" else target.scope_id
    organization_change = mode in {"organization", "area_access"} and (
        moving or role != role_in(target, role_scope_id)
    )
    other_assignments = []
    if mode == "area_access" or (mode == "organization" and not moving and organization_change):
        validate_final_permissions(actor, area, desired)
    if mode == "area_access":
        other_assignments = external_assignments(
            target, area, role, role_changed=organization_change
        )
    protect_final_administrators(
        target,
        current,
        remove,
        add,
        area.scope_id,
        final_role=role,
        organization_change=organization_change,
        role_scope_id=area.scope_id if mode == "area_access" else None,
    )
    assignments = (
        assignment_effects(target, area_id=area.pk, new_role=role, moving=moving)
        if mode in {"organization", "area_access"}
        else []
    )
    revocation_users = (
        {target.pk} if organization_change or moving or remove or add or assignments else set()
    )
    for assignment in assignments:
        revocation_users.update((assignment.supervisor_id, assignment.member_id))
    state = {
        "actor": actor.pk,
        "user": target.pk,
        "revision": target.access_revision,
        "scope": target.scope_id,
        "status": target.status,
        "epoch": target.session_epoch,
        "affected_users": list(
            User.objects.filter(pk__in=revocation_users)
            .order_by("pk")
            .values_list("pk", "access_revision", "session_epoch", "status")
        ),
        "memberships": [(m.pk, m.area_id, m.role, m.updated_at) for m in memberships],
        "responsible": responsible,
        "grants": [(g.pk, g.scope_id, *grant_key(g), g.granted_at) for g in current],
        "sessions": list(
            LoginSession.objects.filter(user_id__in=revocation_users, revoked_at__isnull=True)
            .order_by("key")
            .values_list("key", "epoch", "started_at", "remember_expires_at")
        ),
        "links": list(
            Link.objects.filter(user_id__in=revocation_users, consumed_at__isnull=True)
            .order_by("id")
            .values_list("id", "purpose", "expires_at")
        ),
        "authority": list(
            grants(actor)
            .order_by("id")
            .values_list("id", "scope_id", "resource_id", "capability", "delegable")
        ),
        "destination": (area.pk, area.scope_id, area.code, area.name),
        "role": role,
        "mode": mode,
        "assignments": [(a.pk, a.area_id, a.supervisor_id, a.member_id) for a in assignments],
        "actor_memberships": list(
            Membership.objects.filter(user=actor, ended_at__isnull=True)
            .order_by("id")
            .values_list("pk", "area_id", "role", "updated_at")
        )
        if mode == "area_access"
        else [],
        "external_assignments": [
            (a.pk, a.area_id, a.supervisor_id, a.member_id) for a in other_assignments
        ],
        "permission_catalog": [(row["id"], row["scope"], row["kind_name"]) for row in catalog],
        "permissions": ordered(desired),
        "reason": reason,
    }
    return {
        "actor": actor,
        "target": target,
        "area": area,
        "memberships": memberships,
        "moving": moving,
        "remove": remove,
        "add": add,
        "reason": reason,
        "role": role,
        "mode": mode,
        "organization_change": organization_change,
        "assignment_closures": assignments,
        "revocation_users": revocation_users,
        "hash": plan_hash(state),
        "desired": desired,
    }


def preview_access(context, user_id, data):
    # No audited_operation decorator: previews are strictly read-only, including denial.
    return build_plan(context, user_id, data)


def apply_permission_delta(context, actor, target, removals, additions, scope_id, reason):
    for grant in removals:
        grant.revoked_at, grant.revoked_by = clock.now(), actor
        grant.save(update_fields=["revoked_at", "revoked_by"])
        event(
            context.audit(actor),
            "capability.revoke",
            target,
            scope_id=grant.scope_id,
            reason=reason,
            details={
                "grant_id": str(grant.pk),
                "capability": grant.capability,
                "resource_id": str(grant.resource_id) if grant.resource_id else None,
                "delegable": grant.delegable,
            },
        )
    for capability, resource_id, delegable in ordered(additions):
        grant = Grant.objects.create(
            user=target,
            scope_id=scope_id,
            resource_id=resource_id,
            capability=capability,
            delegable=delegable,
            granted_by=actor,
            reason=reason,
        )
        event(
            context.audit(actor),
            "capability.grant",
            target,
            scope_id=scope_id,
            reason=reason,
            details={
                "grant_id": str(grant.pk),
                "capability": capability,
                "resource_id": str(resource_id) if resource_id else None,
                "delegable": delegable,
            },
        )


@audited_operation("confirmUserAccessManagement")
@transaction.atomic
def confirm_access(context, user_id, data):
    plan = build_plan(context, user_id, data, write=True)
    if data.get("plan_hash") != plan["hash"]:
        raise AccessError("conflict", 409, "La previsualización cambió; vuelve a revisar.")
    actor, target, area = plan["actor"], plan["target"], plan["area"]
    selected_scope = area.scope_id if plan["mode"] == "area_access" else target.scope_id
    current = next((m for m in plan["memberships"] if m.area.scope_id == selected_scope), None)
    if plan["mode"] in {"organization", "area_access"} and (
        current is None or current.area_id != area.pk or current.role != plan["role"]
    ):
        if current:
            current.ended_at = current.updated_at = clock.now()
            current.save(update_fields=["ended_at", "updated_at"])
        membership = Membership.objects.create(
            user=target, area=area, role=plan["role"], created_by=actor
        )
        event(
            context.audit(actor),
            "membership.change",
            target,
            scope_id=area.scope_id,
            reason=plan["reason"],
            details={
                "membership_id": str(membership.pk),
                "area_id": str(area.pk),
                "role": plan["role"],
                "before": {"area_id": str(current.area_id), "role": current.role}
                if current
                else None,
                "after": {"area_id": str(area.pk), "role": plan["role"]},
            },
        )
    apply_permission_delta(
        context, actor, target, plan["remove"], plan["add"], area.scope_id, plan["reason"]
    )
    close_assignments(context, actor, plan["assignment_closures"], exclude_revision_user=target.pk)
    if plan["organization_change"] or plan["moving"] or plan["remove"] or plan["add"]:
        revoke_sessions(target)
        invalidate_links(target)
    target.access_revision += 1
    fields = ["access_revision"]
    if plan["mode"] != "area_access":
        target.scope_id = area.scope_id
        fields.append("scope")
    target.save(update_fields=fields)
    event(
        context.audit(actor),
        "account.access.change",
        target,
        scope_id=area.scope_id,
        reason=plan["reason"],
    )
    return target
