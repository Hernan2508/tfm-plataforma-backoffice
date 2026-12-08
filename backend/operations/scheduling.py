"""Persisted owner round-robin. All scheduling mutations share a bounded lock."""

from django.db import connection, transaction
from django.db.models import Min

from access.errors import AccessError

from .models import JobOwnerTurn, JobScheduler, OperationJob

MAX_TURN = 2**63 - 1


def lock_scheduler():
    if not transaction.get_connection().in_atomic_block:
        raise RuntimeError("Scheduling requires a transaction")
    with connection.cursor() as cursor:
        cursor.execute("SET LOCAL lock_timeout = '1000ms'")
        cursor.execute("SET LOCAL statement_timeout = '2000ms'")
        cursor.execute("SELECT pg_advisory_xact_lock(739214682)")


def allocate(scheduler):
    if scheduler.next_turn >= MAX_TURN:
        raise AccessError("service_unavailable", 503, "Capacidad del planificador alcanzada.")
    scheduler.next_turn += 1
    scheduler.save(update_fields=["next_turn"])
    return scheduler.next_turn


def reconcile():
    scheduler, _ = JobScheduler.objects.get_or_create(pk=1)
    scheduler = JobScheduler.objects.select_for_update().get(pk=1)
    queued = list(
        OperationJob.objects.filter(status="queued")
        .values("owner_id")
        .annotate(oldest=Min("created_at"))
        .order_by("oldest", "owner_id")
    )
    states = {
        state.owner_id: state
        for state in JobOwnerTurn.objects.filter(owner_id__in=[r["owner_id"] for r in queued])
    }
    # Existing queue is enrolled by its oldest request. New arrivals join the tail.
    for row in queued:
        state = states.get(row["owner_id"])
        if state is None:
            state = JobOwnerTurn(owner_id=row["owner_id"])
        if state.ready_turn is None:
            state.ready_turn = allocate(scheduler)
            state.save()
    return scheduler


def select_job():
    scheduler = reconcile()
    owners = JobOwnerTurn.objects.filter(
        owner_id__in=OperationJob.objects.filter(status="queued").values("owner_id")
    ).order_by("ready_turn", "owner_id")
    for owner in owners:
        first_id = (
            OperationJob.objects.filter(owner_id=owner.owner_id, status="queued")
            .order_by("created_at", "pk")
            .values_list("pk", flat=True)
            .first()
        )
        # Lock only the FIFO head; skip a blocked owner rather than overtake its head.
        job = (
            OperationJob.objects.select_for_update(skip_locked=True)
            .filter(pk=first_id, status="queued")
            .first()
        )
        if job is None:
            continue
        remaining = (
            OperationJob.objects.filter(owner_id=owner.owner_id, status="queued")
            .exclude(pk=job.pk)
            .exists()
        )
        owner.ready_turn = allocate(scheduler) if remaining else None
        owner.save(update_fields=["ready_turn"])
        return job
    return None


def clear_idle_owner(owner_id):
    if not OperationJob.objects.filter(owner_id=owner_id, status="queued").exists():
        JobOwnerTurn.objects.filter(owner_id=owner_id).update(ready_turn=None)
