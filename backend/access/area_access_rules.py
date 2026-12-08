"""Selected existing membership edits, distinct from administrative-origin transfers."""

from django.db.models import Q

from .access_management_rules import require_administrator, require_delta_authority
from .authorization import require
from .errors import AccessError
from .models import Membership, SupervisorAssignment


def require_area_access(actor, target, area):
    require_administrator(actor, area.scope_id)
    require(actor, "accounts.read", area.scope_id, hidden=True)
    require(actor, "accounts.update", area.scope_id, hidden=True)
    require(actor, "capabilities.read", area.scope_id, hidden=True)
    if not Membership.objects.filter(user=target, area=area, ended_at__isnull=True).exists():
        raise AccessError("not_found", 404)


def validate_final_permissions(actor, area, desired):
    # Role changes can activate existing grants: unchanged rows still require authority.
    for key in desired:
        require_delta_authority(actor, area.scope_id, key)
        if key[1] is not None:
            require(actor, "masters.read", area.scope_id, key[1], hidden=True)


def external_assignments(target, area, role, *, role_changed):
    rows = list(
        SupervisorAssignment.objects.filter(ended_at__isnull=True)
        .filter(Q(member=target) | Q(supervisor=target))
        .exclude(area=area)
        .order_by("id")
    )
    if (
        role_changed
        and role in {"administrator", "supervisor"}
        and any(row.member_id == target.pk for row in rows)
    ):
        raise AccessError(
            "area_assignment_conflict",
            409,
            "Antes de asignar ese rol, resuelve las asignaciones como miembro en otras áreas mediante su gestión autorizada.",
        )
    return rows
