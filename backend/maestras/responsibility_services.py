"""One authoritative active set; singular field is a transactional compatibility projection."""

from django.db import transaction

from access import clock
from access.audit import audited_operation
from access.authorization import lock_scopes
from access.errors import AccessError
from access.queries import responsibility_people
from access.validation import identifier

from .authorization import master_access
from .events import record_event
from .models import ResponsibilityAssignment, ResponsibilityDesignation
from .validation import expected_revision


def lock_management(context, master_id, candidates):
    # Account mutations and designation changes share the ordered scope locks.
    # Lock candidate users BEFORE the actor/master pair: otherwise a publisher
    # holding its own user row while waiting for this master could deadlock us.
    lock_scopes([])
    _, master = master_access(context, master_id, "masters.delegate")
    list(responsibility_people(master.scope_id, user_ids=candidates, for_update=True))
    return master_access(context, master_id, "masters.delegate", write=True)


def apply_changes(
    context, actor, master, current, add_ids, remove_ids, *, action="master.responsibilities.update"
):
    active_people = {row.responsible_id for row in current}
    current_ids = {row.pk for row in current}
    if not set(remove_ids) <= current_ids or set(add_ids) & active_people:
        raise AccessError("conflict", 409, "La designación ya cambió; actualiza la lista.")
    # Lock and re-read candidates against concurrent account archive or area moves.
    candidates = list(responsibility_people(master.scope_id, user_ids=add_ids, for_update=True))
    if {row["id"] for row in candidates} != set(add_ids):
        raise AccessError(
            "validation_error", 400, "La persona no está activa en el ámbito de la maestra."
        )
    now = clock.now()
    for row in current:
        if row.pk in remove_ids:
            row.ended_at, row.ended_by = now, actor
            row.save(update_fields=["ended_at", "ended_by"])
    created = []
    for user_id in add_ids:
        created.append(
            ResponsibilityDesignation.objects.create(
                master=master, responsible_id=user_id, assigned_at=now, assigned_by=actor
            )
        )
    active = list(
        master.responsibility_designations.filter(ended_at__isnull=True).order_by(
            "assigned_at", "pk"
        )
    )
    # Preserve the old representative while active, otherwise pick deterministically.
    master.responsible_id = next(
        (row.responsible_id for row in active if row.responsible_id == master.responsible_id),
        active[0].responsible_id if active else None,
    )
    master.revision += 1
    master.save(update_fields=["responsible", "revision"])
    record_event(
        context,
        actor,
        master,
        action,
        details={
            "added_assignment_ids": [str(row.pk) for row in created],
            "added_user_ids": [str(pk) for pk in add_ids],
            "ended_assignment_ids": [str(pk) for pk in remove_ids],
        },
    )
    return master


@audited_operation("master.responsibilities.update")
@transaction.atomic
def update_responsibilities(context, master_id, data):
    if not isinstance(data, dict) or set(data) != {
        "expected_revision",
        "add_user_ids",
        "remove_assignment_ids",
    }:
        raise AccessError("validation_error")
    additions, removals = data["add_user_ids"], data["remove_assignment_ids"]
    if (
        not isinstance(additions, list)
        or not isinstance(removals, list)
        or not 1 <= len(additions) + len(removals) <= 100
    ):
        raise AccessError("validation_error")
    additions = [identifier(value) for value in additions]
    removals = [identifier(value) for value in removals]
    if len(set(additions)) != len(additions) or len(set(removals)) != len(removals):
        raise AccessError("validation_error")
    actor, master = lock_management(context, master_id, additions)
    expected_revision(master.revision, data["expected_revision"])
    current = list(master.responsibility_designations.filter(ended_at__isnull=True))
    return apply_changes(context, actor, master, current, additions, removals)


@audited_operation("master.responsibility.update")
@transaction.atomic
def update_single(context, master_id, revision, responsible_id):
    responsible_id = identifier(responsible_id, optional=True)
    actor, master = lock_management(context, master_id, [responsible_id] if responsible_id else [])
    expected_revision(master.revision, revision)
    current = list(master.responsibility_designations.filter(ended_at__isnull=True))
    if len(current) > 1:
        raise AccessError(
            "conflict", 409, "Esta maestra tiene varios responsables; usa la gestión plural."
        )
    if responsible_id and not list(
        responsibility_people(master.scope_id, user_ids=[responsible_id], for_update=True)
    ):
        raise AccessError("validation_error", 400, "Responsable no disponible en este ámbito.")
    additions = (
        [responsible_id]
        if responsible_id and (not current or current[0].responsible_id != responsible_id)
        else []
    )
    removals = [row.pk for row in current if row.responsible_id != responsible_id]
    result = apply_changes(
        context, actor, master, current, additions, removals, action="master.responsibility.update"
    )
    ResponsibilityAssignment.objects.create(
        master=master, responsible_id=responsible_id, assigned_by=actor
    )
    return result
