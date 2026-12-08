"""Explicit invitation assignments validated before any account writes."""

from .access_management_rules import (
    ROLES,
    normalize_permissions,
    require_administrator,
    require_delta_authority,
)
from .authorization import require
from .errors import AccessError
from .permission_catalog import catalog_resources, validate_catalog_permissions
from .validation import identifier


def assignment_input(rows):
    if not isinstance(rows, list) or not 1 <= len(rows) <= 100:
        raise AccessError("validation_error", 400)
    assignments = {}
    count = 0
    for row in rows:
        if not isinstance(row, dict) or set(row) != {"area_id", "role", "permissions"}:
            raise AccessError("validation_error", 400)
        area_id = identifier(row["area_id"])
        if (
            area_id in assignments
            or row["role"] not in ROLES
            or not isinstance(row["permissions"], list)
        ):
            raise AccessError("validation_error", 400)
        count += len(row["permissions"])
        if count > 500:
            raise AccessError("validation_error", 400)
        assignments[area_id] = (row["role"], row["permissions"])
    return assignments


def assignment_plan(actor, areas, assignments):
    plan = {}
    catalog = catalog_resources([area.scope_id for area in areas])
    for area in areas:
        require_administrator(actor, area.scope_id)
        role, permissions = assignments[area.pk]
        desired = normalize_permissions(permissions, area)
        for permission in desired:
            require_delta_authority(actor, area.scope_id, permission)
            if permission[1] is not None:
                require(actor, "masters.read", area.scope_id, permission[1], hidden=True)
        validate_catalog_permissions(
            [], desired, [row for row in catalog if row["scope"] == area.scope_id], strict=True
        )
        plan[area.pk] = (role, desired)
    return plan
