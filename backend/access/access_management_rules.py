"""Administrative authority, explicit final permission sets and safe deltas."""

import hashlib
import json

from django.conf import settings
from django.db.models import Q

from .authorization import ADMIN_CAPABILITIES, effective_administrators, grants, require
from .errors import AccessError
from .models import Area, Grant, Master
from .validation import identifier, optional_reason

ROLES = ("viewer", "operator", "supervisor", "administrator")
TEMPLATES = {
    "viewer": {"masters.read"},
    "operator": {"masters.read", "masters.edit", "masters.import", "masters.export"},
    "supervisor": {
        "masters.read",
        "masters.edit",
        "masters.import",
        "masters.publish",
        "masters.export",
    },
    "administrator": set(settings.POLICY["capabilities"]),
}


def require_administrator(actor, scope_id):
    current = grants(actor).filter(
        scope_id=scope_id, resource__isnull=True, capability__in=ADMIN_CAPABILITIES
    )
    if actor.pk not in effective_administrators(current):
        raise AccessError("permission_denied", 403)


def delegable(actor, capability, scope_id, resource_id):
    return (
        grants(actor)
        .filter(scope_id=scope_id, capability=capability, delegable=True)
        .filter(Q(resource__isnull=True) | Q(resource_id=resource_id))
        .exists()
    )


def require_delta_authority(actor, scope_id, key, *, revoke=False):
    capability, resource, _ = key
    require(actor, "capabilities.revoke" if revoke else "capabilities.grant", scope_id)
    if not delegable(actor, capability, scope_id, resource):
        raise AccessError("permission_denied", 403)


def normalize_permissions(values, area):
    if not isinstance(values, list) or len(values) > 500:
        raise AccessError("validation_error")
    permissions = set()
    for value in values:
        if not isinstance(value, dict) or set(value) != {"capability", "resource_id", "delegable"}:
            raise AccessError("validation_error")
        cap, resource, delegate = (
            value["capability"],
            identifier(value["resource_id"], optional=True),
            value["delegable"],
        )
        if (
            cap not in settings.POLICY["capabilities"]
            or type(delegate) is not bool
            or bool(resource) != cap.startswith("masters.")
        ):
            raise AccessError("validation_error")
        if resource and not Master.objects.filter(pk=resource, scope_id=area.scope_id).exists():
            raise AccessError("validation_error")
        key = (cap, resource, delegate)
        if any(previous[:2] == key[:2] for previous in permissions):
            raise AccessError("validation_error")
        permissions.add(key)
    return permissions


def grant_key(grant):
    return grant.capability, grant.resource_id, grant.delegable


def permission_dto(key):
    cap, resource, delegate = key
    return {
        "capability": cap,
        "resource_id": str(resource) if resource else None,
        "delegable": delegate,
    }


def ordered(values):
    return sorted(values, key=lambda key: (key[0], str(key[1]), key[2]))


def plan_hash(state):
    return hashlib.sha256(
        json.dumps(
            state, sort_keys=True, ensure_ascii=False, default=str, separators=(",", ":")
        ).encode()
    ).hexdigest()


def revision(actual, expected):
    if type(expected) is not int or expected < 0:
        raise AccessError("validation_error")
    if actual != expected:
        raise AccessError("conflict", 409, "La gestión de acceso cambió; vuelve a consultar.")


def destination(data):
    if data.get("role") not in ROLES:
        raise AccessError("validation_error")
    area = Area.objects.filter(pk=identifier(data.get("area_id"))).first()
    if area is None:
        raise AccessError("not_found", 404)
    return area, optional_reason(data.get("reason"))


def protect_final_administrators(
    target,
    previous,
    removals,
    additions,
    destination_scope,
    *,
    archive=False,
    final_role=None,
    organization_change=False,
    role_scope_id=None,
):
    if target.status != "active":
        return
    scopes = {grant.scope_id for grant in removals}
    if organization_change:
        scopes.add(target.scope_id if role_scope_id is None else role_scope_id)
    for scope_id in scopes:
        rows = Grant.objects.filter(
            scope_id=scope_id,
            revoked_at__isnull=True,
            user__status="active",
            resource__isnull=True,
            capability__in=ADMIN_CAPABILITIES,
        )
        before = effective_administrators(rows)
        remaining = {
            grant.capability
            for grant in previous
            if grant.scope_id == scope_id
            and grant.resource_id is None
            and grant.delegable
            and grant not in removals
        }
        if scope_id == destination_scope:
            remaining |= {
                cap for cap, resource, delegate in additions if resource is None and delegate
            }
        if archive:
            remaining = set()
        if (
            organization_change
            and (role_scope_id is None or scope_id == role_scope_id)
            and (scope_id != destination_scope or final_role != "administrator")
        ):
            remaining = set()
        if (
            target.pk in before
            and not (before - {target.pk})
            and not ADMIN_CAPABILITIES <= remaining
        ):
            raise AccessError("last_administrator", 409)
