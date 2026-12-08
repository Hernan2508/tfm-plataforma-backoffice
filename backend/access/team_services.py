"""Explicit supervisor assignments, historical closure and scoped administration."""

from django.db import transaction
from django.db.models import F, Q

from . import clock
from .access_management_rules import require_administrator, revision
from .audit import audited_operation, event
from .authorization import lock_scopes
from .configuration_policy import eligible_member_ids, require_area_admin
from .context import resolve_actor
from .errors import AccessError
from .models import Area, SupervisorAssignment, User
from .session_services import revoke_sessions
from .tokens import invalidate_links
from .validation import identifier


def assignment_effects(user, *, area_id=None, new_role=None, moving=False, closing=False):
    query = SupervisorAssignment.objects.filter(ended_at__isnull=True).select_related("area")
    if closing or moving:
        return list(query.filter(Q(supervisor=user) | Q(member=user)).order_by("pk"))
    predicate = Q(pk__in=[])
    if new_role != "supervisor":
        predicate |= Q(supervisor=user, area_id=area_id)
    if new_role not in ("viewer", "operator"):
        predicate |= Q(member=user, area_id=area_id)
    return list(query.filter(predicate).order_by("pk"))


def close_assignments(context, actor, assignments, *, exclude_revision_user=None):
    affected = set()
    for assignment in assignments:
        if assignment.ended_at is not None:
            continue
        assignment.ended_at = clock.now()
        assignment.ended_by = actor
        assignment.save(update_fields=["ended_at", "ended_by"])
        affected.update((assignment.supervisor_id, assignment.member_id))
        event(
            context.audit(actor),
            "team.assignment.end",
            account_id=assignment.member_id,
            scope_id=assignment.area.scope_id,
            details={
                "assignment_id": str(assignment.pk),
                "supervisor_id": str(assignment.supervisor_id),
                "area_id": str(assignment.area_id),
            },
        )
    for pk in sorted(affected, key=str):
        user = User.objects.select_for_update().get(pk=pk)
        revoke_sessions(user)
        invalidate_links(user)
        if pk != exclude_revision_user:
            User.objects.filter(pk=pk).update(access_revision=F("access_revision") + 1)


def assignment_state(context, user_id):
    actor = resolve_actor(context)
    target = User.objects.filter(pk=identifier(user_id)).first()
    if target is None:
        raise AccessError("not_found", 404)
    try:
        require_administrator(actor, target.scope_id)
        require_area_admin(actor, target.scope_id, "accounts.update")
    except AccessError:
        raise AccessError("not_found", 404) from None
    if target.pk == actor.pk:
        raise AccessError("not_found", 404)
    area = Area.objects.filter(scope_id=target.scope_id).first()
    if area is None:
        raise AccessError("conflict", 409, "El ámbito no tiene área configurada.")
    supervisors = (
        User.objects.filter(
            status="active",
            archived_at__isnull=True,
            area_memberships__area=area,
            area_memberships__ended_at__isnull=True,
            area_memberships__role="supervisor",
        )
        .exclude(pk=target.pk)
        .order_by("display_name", "id")
        .distinct()
    )
    current = (
        SupervisorAssignment.objects.filter(member=target, area=area, ended_at__isnull=True)
        .select_related("supervisor")
        .first()
    )
    eligible = eligible_member_ids(area.pk).filter(pk=target.pk).exists()
    return actor, target, area, supervisors, current, eligible


@audited_operation("updateUserTeamAssignment")
@transaction.atomic
def assign_supervisor(context, user_id, data):
    lock_scopes([])
    actor = resolve_actor(context, for_update=True)
    target = User.objects.select_for_update().filter(pk=identifier(user_id)).first()
    if target is None:
        raise AccessError("not_found", 404)
    # Revalidate all authority and candidate state after acquiring the common locks.
    _, _, area, supervisors, current, eligible = assignment_state(context, target.pk)
    revision(target.access_revision, data.get("expected_revision"))
    if set(data) != {"expected_revision", "supervisor_id"}:
        raise AccessError("validation_error")
    supervisor_id = identifier(data.get("supervisor_id"), optional=True)
    if supervisor_id is not None and not eligible:
        raise AccessError("not_found", 404)
    if supervisor_id is not None:
        supervisor = (
            User.objects.select_for_update()
            .filter(pk=supervisor_id, pk__in=supervisors.values("pk"))
            .first()
        )
        if supervisor is None:
            raise AccessError("not_found", 404)
    if (current.supervisor_id if current else None) == supervisor_id:
        return target, current
    if current:
        close_assignments(context, actor, [current], exclude_revision_user=target.pk)
    created = None
    if supervisor_id is not None:
        created = SupervisorAssignment.objects.create(
            area=area, supervisor_id=supervisor_id, member=target, assigned_by=actor
        )
        supervisor = User.objects.select_for_update().get(pk=supervisor_id)
        User.objects.filter(pk=supervisor_id).update(access_revision=F("access_revision") + 1)
        revoke_sessions(supervisor)
        invalidate_links(supervisor)
        event(
            context.audit(actor),
            "team.assignment.add",
            target,
            scope_id=area.scope_id,
            details={
                "assignment_id": str(created.pk),
                "supervisor_id": str(supervisor_id),
                "area_id": str(area.pk),
            },
        )
    revoke_sessions(target)
    invalidate_links(target)
    User.objects.filter(pk=target.pk).update(access_revision=F("access_revision") + 1)
    target.refresh_from_db(fields=["access_revision"])
    return target, created
