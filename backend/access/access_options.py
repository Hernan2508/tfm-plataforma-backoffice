"""Shared scoped permission catalogs; templates propose sets but never grant them."""

from .access_management_rules import ROLES, TEMPLATES, permission_dto
from .authorization import ADMIN_CAPABILITIES
from .configuration_policy import SUPERVISOR_CAPABILITIES
from .models import Area
from .permission_catalog import catalog_resources


def administrative_scopes(rows, roles):
    administrative = {}
    for grant in rows:
        if grant.resource_id is None and grant.delegable:
            administrative.setdefault(grant.scope_id, set()).add(grant.capability)
    return {
        scope
        for scope, caps in administrative.items()
        if ADMIN_CAPABILITIES <= caps and roles.get(scope) == "administrator"
    }


def permission_checker(rows, roles):
    def can(cap, scope, resource, delegate=False):
        if not cap.startswith("masters.") and not (
            roles.get(scope) == "administrator"
            or (roles.get(scope) == "supervisor" and cap in SUPERVISOR_CAPABILITIES)
        ):
            return False
        return any(
            grant.capability == cap
            and grant.scope_id == scope
            and grant.resource_id in (None, resource)
            and (not delegate or grant.delegable)
            for grant in rows
        )

    return can


def area_options(scope_ids, can, *, supervisor=False, catalog=None):
    masters = {}
    for resource in catalog_resources(scope_ids) if catalog is None else catalog:
        if resource["scope"] in scope_ids:
            masters.setdefault(resource["scope"], []).append(resource)
    areas = []
    for area in Area.objects.filter(scope_id__in=scope_ids).order_by("code", "id"):
        permissions = []
        resources = []
        for resource in masters.get(area.scope_id, []):
            capabilities = [
                cap
                for cap in TEMPLATES["administrator"]
                if cap.startswith("masters.") and can(cap, area.scope_id, resource["id"], True)
            ]
            if capabilities and can("masters.read", area.scope_id, resource["id"]):
                resources.append({"id": str(resource["id"]), "name": resource["name"]})
                permissions.extend(
                    permission_dto((cap, resource["id"], True)) for cap in sorted(capabilities)
                )
        permissions.extend(
            permission_dto((cap, None, True))
            for cap in sorted(TEMPLATES["administrator"])
            if not supervisor
            and not cap.startswith("masters.")
            and can(cap, area.scope_id, None, True)
        )
        areas.append(
            {
                "area": {"id": str(area.pk), "code": area.code, "name": area.name},
                "resources": resources,
                "permissions": permissions,
            }
        )
    return areas


def options_projection(areas, *, include_templates=True):
    manageable = []
    options = set()
    for entry in areas:
        resources = [
            {
                **resource,
                "available_permissions": [
                    p for p in entry["permissions"] if p["resource_id"] == resource["id"]
                ],
            }
            for resource in entry["resources"]
        ]
        manageable.append(
            {
                "area": entry["area"],
                "resources": resources,
                "available_permissions": entry["permissions"],
            }
        )
        options.update(p["capability"] for p in entry["permissions"])
    templates = (
        [
            {
                "role": role,
                "version": 1,
                "scope_capabilities": sorted(
                    cap for cap in TEMPLATES[role] & options if not cap.startswith("masters.")
                ),
                "resource_capabilities": sorted(
                    cap for cap in TEMPLATES[role] & options if cap.startswith("masters.")
                ),
                "delegable_capabilities": sorted(TEMPLATES[role] & options)
                if role == "administrator"
                else [],
            }
            for role in ROLES
        ]
        if include_templates
        else []
    )
    return {"areas": manageable, "role_templates": templates}
