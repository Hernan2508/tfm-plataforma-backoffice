"""Current scoped grants, delegation authority and administrative locking."""

from django.db.models import F, Q

from .errors import AccessError
from .models import Grant, Scope


def grants(user):
    return Grant.objects.filter(user=user, revoked_at__isnull=True)


def has(user, capability, scope_id, resource_id=None):
    if not capability.startswith("masters."):
        from .configuration_policy import configuration_scope_ids

        if scope_id not in configuration_scope_ids(user, capability):
            return False
    return (
        grants(user)
        .filter(capability=capability, scope_id=scope_id)
        .filter(Q(resource__isnull=True) | Q(resource_id=resource_id))
        .exists()
    )


def require(user, capability, scope_id, resource_id=None, hidden=False):
    if not has(user, capability, scope_id, resource_id):
        raise AccessError("not_found" if hidden else "permission_denied", 404 if hidden else 403)


def lock_scopes(ids):
    # Every grant/state mutation uses the same ordered lock set. READ COMMITTED
    # sees the previous winner after waiting, including concurrent deactivations.
    # Local catalog is small. Lock all scopes to also cover a concurrent new
    # cross-scope grant while discovering the affected scopes of an account.
    # Preserve mutual exclusion without blocking FK KEY SHARE checks made by
    # login/reset transactions already holding the account row.
    return list(Scope.objects.select_for_update(no_key=True).order_by("id"))


ADMIN_CAPABILITIES = frozenset(
    {
        "accounts.read",
        "accounts.create",
        "accounts.reactivate",
        "capabilities.read",
        "capabilities.grant",
        "capabilities.revoke",
    }
)


def effective_administrators(qs, *, require_role=True):
    qs = qs.filter(user__status="active", user__archived_at__isnull=True)
    if require_role:
        qs = qs.filter(
            user__area_memberships__ended_at__isnull=True,
            user__area_memberships__role="administrator",
            user__area_memberships__area__scope_id=F("scope_id"),
        )
    by_user = {}
    for user_id, scope_id, capability, delegable in qs.values_list(
        "user_id", "scope_id", "capability", "delegable"
    ):
        if delegable:
            by_user.setdefault((user_id, scope_id), set()).add(capability)
    return {
        user_id
        for (user_id, _), capabilities in by_user.items()
        if ADMIN_CAPABILITIES <= capabilities
    }


def protect_last(user, scope_ids, grant=None):
    if user.status != "active":
        return
    for scope_id in set(scope_ids):
        q = Grant.objects.filter(
            scope_id=scope_id,
            user__status="active",
            capability__in=ADMIN_CAPABILITIES,
            resource__isnull=True,
            revoked_at__isnull=True,
        )
        before = effective_administrators(q)
        after = effective_administrators(q.exclude(id=grant.id) if grant else q.exclude(user=user))
        if user.pk in before and not after:
            raise AccessError(
                "last_administrator",
                409,
                "Debe conservarse un administrador efectivo y delegable en el ámbito.",
            )
