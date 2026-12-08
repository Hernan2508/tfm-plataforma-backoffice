"""Explicit initial organizational metadata; never grants authority from a role."""

from django.db import transaction
from django.db.models import F, Q

from .audit import event
from .authorization import ADMIN_CAPABILITIES, effective_administrators, grants, lock_scopes
from .context import resolve_actor
from .errors import AccessError
from .models import Area, Membership, Scope, User
from .validation import bounded_text, identifier


@transaction.atomic
def configure_areas(context, *, com_scope_id, stc_scope_id, reason, apply=False):
    scopes = {"COM": identifier(com_scope_id), "STC": identifier(stc_scope_id)}
    reason = bounded_text(reason, 250)
    if scopes["COM"] == scopes["STC"] or Scope.objects.filter(pk__in=scopes.values()).count() != 2:
        raise AccessError("validation_error", 400, "Se requieren dos ámbitos distintos existentes.")
    if apply:
        lock_scopes(scopes.values())
    actor = resolve_actor(context, for_update=apply)
    for scope_id in scopes.values():
        authority = grants(actor).filter(
            scope_id=scope_id, resource__isnull=True, capability__in=ADMIN_CAPABILITIES
        )
        # Explicit local metadata initialization precedes role activation; no API uses this bypass.
        if actor.pk not in effective_administrators(authority, require_role=False):
            raise AccessError(
                "permission_denied",
                403,
                "Se requiere administración efectiva delegable en ambos ámbitos.",
            )
    plan = []
    for code, scope_id in scopes.items():
        candidates = Area.objects.filter(Q(code=code) | Q(scope_id=scope_id))
        if apply:
            candidates = candidates.select_for_update()
        existing = list(candidates)
        if len(existing) > 1 or any(
            a.code != code or a.name != code or a.scope_id != scope_id for a in existing
        ):
            raise AccessError("conflict", 409, "Área existente incompatible; no se reasigna.")
        area = existing[0] if existing else None
        users = User.objects.filter(scope_id=scope_id).order_by("pk")
        if apply:
            users = users.select_for_update()
        users = list(users.only("id"))
        user_ids = [u.pk for u in users]
        memberships = (
            Membership.objects.filter(area=area, user_id__in=user_ids, ended_at__isnull=True)
            if area
            else Membership.objects.none()
        )
        if apply:
            memberships = memberships.select_for_update()
        existing_memberships = list(memberships)
        if any(m.role is not None for m in existing_memberships):
            raise AccessError(
                "conflict", 409, "La membresía ya tiene rol explícito; requiere revisión."
            )
        present = {m.user_id for m in existing_memberships}
        missing = [u for u in users if u.pk not in present]
        plan.append((code, scope_id, area, missing))
    # Both areas are validated before the first write. Transaction rolls back all.
    created_areas = created_memberships = 0
    for code, scope_id, area, missing in plan:
        if not apply:
            continue
        if area is None:
            area = Area.objects.create(code=code, name=code, scope_id=scope_id)
            created_areas += 1
            event(
                context.audit(actor),
                "area.configure",
                scope_id=scope_id,
                reason=f"{reason}; area={area.pk}; code={code}",
            )
        for user in missing:
            membership = Membership.objects.create(
                user_id=user.pk, area=area, role=None, created_by=actor
            )
            User.objects.filter(pk=user.pk).update(access_revision=F("access_revision") + 1)
            created_memberships += 1
            event(
                context.audit(actor),
                "membership.initialize",
                account_id=user.pk,
                scope_id=scope_id,
                reason=f"{reason}; membership={membership.pk}; area={area.pk}; role=null",
            )
    return {
        "mode": "apply" if apply else "dry-run",
        "areas_to_create": sum(area is None for _, _, area, _ in plan),
        "memberships_to_create": sum(len(missing) for _, _, _, missing in plan),
        "areas_created": created_areas,
        "memberships_created": created_memberships,
        "correlation_id": str(context.correlation_id),
    }
