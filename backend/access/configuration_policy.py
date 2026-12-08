"""Role ceilings plus existing Grants, with explicit per-user supervisor scope."""

from django.db.models import F, Q

from .errors import AccessError
from .models import Grant, Membership, SupervisorAssignment, User

SUPERVISOR_CAPABILITIES = frozenset(
    {
        "accounts.read",
        "accounts.update",
        "accounts.deactivate",
        "accounts.reactivate",
        "accounts.sessions.revoke",
        "capabilities.read",
        "capabilities.grant",
        "capabilities.revoke",
    }
)


def role_in(user, scope_id):
    return (
        Membership.objects.filter(user_id=user.pk, area__scope_id=scope_id, ended_at__isnull=True)
        .values_list("role", flat=True)
        .first()
    )


def raw_has(user, capability, scope_id):
    return Grant.objects.filter(
        user_id=user.pk,
        scope_id=scope_id,
        capability=capability,
        resource__isnull=True,
        revoked_at__isnull=True,
    ).exists()


def admin_scopes(user):
    return Membership.objects.filter(
        user_id=user.pk, role="administrator", ended_at__isnull=True
    ).values_list("area__scope_id", flat=True)


def configuration_scope_ids(user, capability):
    assigned = Grant.objects.filter(
        user_id=user.pk, capability=capability, resource__isnull=True, revoked_at__isnull=True
    ).values_list("scope_id", flat=True)
    roles = ["administrator"]
    if capability in SUPERVISOR_CAPABILITIES:
        roles.append("supervisor")
    return Membership.objects.filter(
        user_id=user.pk, role__in=roles, ended_at__isnull=True, area__scope_id__in=assigned
    ).values_list("area__scope_id", flat=True)


def eligible_member_ids(area_id):
    # A globally privileged person is not a supervisor's ordinary team member.
    protected = Membership.objects.filter(
        ended_at__isnull=True, role__in=["administrator", "supervisor"]
    ).values("user_id")
    return (
        User.objects.filter(
            scope__area__pk=area_id,
            archived_at__isnull=True,
            area_memberships__area_id=area_id,
            area_memberships__ended_at__isnull=True,
            area_memberships__role__in=["viewer", "operator"],
        )
        .exclude(pk__in=protected)
        .values("pk")
    )


def allowed_users(user, capability):
    scopes = configuration_scope_ids(user, capability)
    administrator = Membership.objects.filter(
        user_id=user.pk, role="administrator", ended_at__isnull=True, area__scope_id__in=scopes
    ).values("area__scope_id")
    supervisor_areas = Membership.objects.filter(
        user_id=user.pk, role="supervisor", ended_at__isnull=True, area__scope_id__in=scopes
    ).values("area_id")
    assigned = SupervisorAssignment.objects.filter(
        supervisor_id=user.pk, ended_at__isnull=True, area_id__in=supervisor_areas
    )
    protected = Membership.objects.filter(
        ended_at__isnull=True, role__in=["administrator", "supervisor"]
    ).values("user_id")
    assigned = assigned.filter(
        member__scope_id=F("area__scope_id"),
        member__archived_at__isnull=True,
        member__area_memberships__area_id=F("area_id"),
        member__area_memberships__ended_at__isnull=True,
        member__area_memberships__role__in=["viewer", "operator"],
    ).exclude(member_id__in=protected)
    return User.objects.filter(
        Q(scope_id__in=administrator) | Q(pk__in=assigned.values("member_id"))
    ).distinct()


def require_target(actor, target, capability, *, allow_self=False):
    if allow_self and actor.pk == target.pk:
        return
    if actor.pk == target.pk or not allowed_users(actor, capability).filter(pk=target.pk).exists():
        raise AccessError("not_found", 404)


def require_area_admin(actor, scope_id, capability=None):
    if role_in(actor, scope_id) != "administrator":
        raise AccessError("not_found", 404)
    if capability is not None and not raw_has(actor, capability, scope_id):
        raise AccessError("not_found", 404)


def require_permission_target(actor, target, scope_id, capability):
    if actor.pk == target.pk:
        raise AccessError("permission_denied", 403).identify_account(target)
    require_target(actor, target, capability)
    if scope_id != target.scope_id and role_in(actor, scope_id) != "administrator":
        raise AccessError("not_found", 404)


def require_supervisor_permission_ceiling(actor, target, scope_id, permission):
    if role_in(actor, target.scope_id) == "supervisor" and (
        scope_id != target.scope_id or not permission.startswith("masters.")
    ):
        raise AccessError("not_found", 404)


def permission_mutator(role, scope_id, rows):
    """A usable mutation grant and a delegable permission ceiling, without name-edit authority."""
    if role not in ("administrator", "supervisor"):
        return False
    scoped = [grant for grant in rows if grant.scope_id == scope_id]
    mutation = any(
        grant.resource_id is None
        and grant.capability in ("capabilities.grant", "capabilities.revoke")
        for grant in scoped
    )
    return mutation and any(
        grant.delegable and (role == "administrator" or grant.capability.startswith("masters."))
        for grant in scoped
    )
