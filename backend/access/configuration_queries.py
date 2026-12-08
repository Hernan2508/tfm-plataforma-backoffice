"""Explicit configuration contexts; organizational and authorization IDs differ."""

from .configuration_policy import configuration_scope_ids
from .models import Membership


def configuration_contexts(user):
    readable = set(configuration_scope_ids(user, "accounts.read"))
    memberships = (
        Membership.objects.filter(user=user, ended_at__isnull=True)
        .select_related("area")
        .order_by("area__code", "id")
    )
    contexts = []
    for membership in memberships:
        area = membership.area
        role = membership.role
        users_scope = "none"
        if area.scope_id in readable:
            if role == "administrator":
                users_scope = "area"
            elif role == "supervisor":
                users_scope = "team"
        contexts.append(
            {
                "scope_id": str(area.scope_id),
                "area": {"id": str(area.pk), "code": area.code, "name": area.name},
                "role": role,
                "users_scope": users_scope,
                "supervisor_id": str(user.pk) if users_scope == "team" else None,
            }
        )
    return contexts


def effective_grants(user):
    from .authorization import grants
    from .configuration_policy import SUPERVISOR_CAPABILITIES

    roles = {row["scope_id"]: row["role"] for row in configuration_contexts(user)}
    result = []
    for grant in (
        grants(user)
        .select_related("scope", "scope__area", "resource")
        .order_by("scope_id", "capability", "resource_id", "id")
    ):
        role = roles.get(str(grant.scope_id))
        if grant.capability.startswith("masters."):
            effective_scope = "resource"
        elif role == "administrator":
            effective_scope = "area"
        elif role == "supervisor" and grant.capability in SUPERVISOR_CAPABILITIES:
            effective_scope = "team"
        else:
            continue
        result.append((grant, effective_scope))
    return result


def configuration(user, effective):
    from django.conf import settings

    contexts = configuration_contexts(user)
    sections = ["profile", "security", "own_permissions"]
    if any(row["users_scope"] != "none" for row in contexts):
        sections.append("users")
    if any(grant.capability == "audit.read" for grant, _ in effective):
        sections.append("activity")
    groups = {}
    names = {}
    for grant, effective_scope in effective:
        module = "masters" if grant.capability.startswith("masters.") else "configuration"
        key = (
            module,
            str(grant.scope_id),
            str(grant.resource_id) if grant.resource_id else None,
            effective_scope,
        )
        groups.setdefault(key, set()).add(grant.capability)
        area = getattr(grant.scope, "area", None)
        names[key] = (
            area.name if area else "Área sin configurar",
            grant.resource.name if grant.resource_id else None,
        )
    return {
        "mail_policy": {
            "mode": settings.ACCESS_MAIL_MODE,
            "recipient_policy": "test_or_real"
            if settings.ACCESS_MAIL_MODE == "gmail"
            else "test_only",
        },
        "sections": sections,
        "contexts": contexts,
        "permission_groups": [
            {
                "module": key[0],
                "scope_id": key[1],
                "scope_name": names[key][0],
                "resource_id": key[2],
                "resource_name": names[key][1],
                "effective_scope": key[3],
                "capabilities": sorted(caps),
            }
            for key, caps in groups.items()
        ],
    }
