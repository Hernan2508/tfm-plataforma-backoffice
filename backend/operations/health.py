"""Minimal API readiness, detailed local probes, and finite worker heartbeats."""

import threading
import time
from datetime import timedelta
from uuid import uuid4

import psycopg
import redis
from django.conf import settings
from django.db import close_old_connections, connection

from access import clock

from .models import OperationJob, WorkerHeartbeat


def dependency_status():
    checks = {"database": False, "limiter": False, "private_storage": False}
    try:
        params = connection.get_connection_params()
        params.update(connect_timeout=2, options="-c statement_timeout=1000 -c lock_timeout=1000")
        with psycopg.connect(**params, autocommit=True) as probe_connection:
            with probe_connection.cursor() as cursor:
                cursor.execute("SELECT 1")
                checks["database"] = cursor.fetchone() == (1,)
    except Exception:
        pass
    try:
        client = redis.Redis.from_url(
            settings.REDIS_URL, socket_connect_timeout=1, socket_timeout=1
        )
        try:
            checks["limiter"] = bool(client.ping())
        finally:
            client.close()
    except Exception:
        pass
    try:
        from maestras.public import job_storage_root

        root = job_storage_root()
        probe = root / (".ready-" + str(uuid4()))
        try:
            with probe.open("xb") as handle:
                handle.write(b"1")
            checks["private_storage"] = probe.read_bytes() == b"1"
        finally:
            probe.unlink(missing_ok=True)
    except Exception:
        pass
    return checks


def readiness_status():
    return all(dependency_status().values())


def heartbeat_snapshot(role=None):
    current = clock.now()
    roles = [role] if role else ["mail", "signals", "jobs"]
    result = {}
    for selected in roles:
        rows = WorkerHeartbeat.objects.filter(role=selected)
        alive = rows.filter(
            seen_at__gt=current - timedelta(seconds=settings.OPS_WORKER_STALE_SECONDS)
        )
        result[selected] = {
            "alive": alive.exists(),
            "instances": alive.count(),
            "stale_instances": rows.filter(
                seen_at__lte=current - timedelta(seconds=settings.OPS_WORKER_STALE_SECONDS)
            ).count(),
        }
    return result


class Heartbeat:
    def __init__(self, roles, *, interval=15):
        self.interval = interval
        self.ids = {role: uuid4() for role in roles}
        self.last = 0
        self.stop = threading.Event()
        self.thread = None

    def __enter__(self):
        self.beat()

        def pulse():
            try:
                while not self.stop.wait(self.interval):
                    try:
                        self.beat()
                    except Exception:
                        # Lost DB is reflected by stale heartbeat, never fake success.
                        pass
                    finally:
                        close_old_connections()
            finally:
                close_old_connections()

        self.thread = threading.Thread(target=pulse, name="worker-heartbeat", daemon=True)
        self.thread.start()
        return self

    def __exit__(self, *exc):
        self.stop.set()
        self.thread.join(timeout=3)

    def beat(self, *, progressed=()):
        if not progressed and time.monotonic() - self.last < self.interval:
            return
        self.last = time.monotonic()
        for role, key in self.ids.items():
            defaults = {"role": role, "seen_at": clock.now(), "state": "active"}
            if role in progressed:
                defaults["progressed_at"] = clock.now()
            WorkerHeartbeat.objects.update_or_create(pk=key, defaults=defaults)


def operational_snapshot():
    from access.queries import access_request_mail_operational_counts, mail_operational_counts
    from notifications.models import NotificationOutbox

    from .resources import resource_snapshot

    resources = resource_snapshot()
    thresholds = {
        "worker_stale_seconds": settings.OPS_WORKER_STALE_SECONDS,
        "backlog_seconds": settings.OPS_BACKLOG_SECONDS,
        "recent_failure_seconds": settings.OPS_RECENT_FAILURE_SECONDS,
        "disk_min_free_bytes": settings.OPS_DISK_MIN_FREE_BYTES or None,
        "memory_max_percent": settings.OPS_MEMORY_MAX_PERCENT or None,
    }
    deps = dependency_status()
    if not deps["database"]:
        return {
            "ready": False,
            "dependencies": deps,
            "resources": resources,
            "thresholds": thresholds,
            "workers": {},
            "queues": {},
            "alerts": [name + "_unavailable" for name, ok in deps.items() if not ok],
        }
    workers = heartbeat_snapshot()
    queues = {
        "jobs_queued": OperationJob.objects.filter(status="queued").count(),
        "jobs_failed": OperationJob.objects.filter(status="failed").count(),
        "signals_pending": NotificationOutbox.objects.filter(
            status__in=["pending", "running"]
        ).count(),
        "signals_failed": NotificationOutbox.objects.filter(status="failed").count(),
        **mail_operational_counts(),
        **access_request_mail_operational_counts(),
    }
    alerts = [name + "_unavailable" for name, ok in deps.items() if not ok]
    alerts += [name + "_worker_stale" for name, value in workers.items() if not value["alive"]]
    window = clock.now() - timedelta(seconds=settings.OPS_RECENT_FAILURE_SECONDS)
    active_jobs = OperationJob.objects.filter(status__in=["queued", "running"])
    active_signals = NotificationOutbox.objects.filter(status__in=["pending", "running"])

    def age(query, field):
        oldest = query.order_by(field).values_list(field, flat=True).first()
        return max(0, int((clock.now() - oldest).total_seconds())) if oldest else None

    queues["jobs_oldest_pending_seconds"] = age(active_jobs, "created_at")
    queues["signals_oldest_pending_seconds"] = age(active_signals, "created_at")
    recent = {
        "jobs_failed_recent": OperationJob.objects.filter(
            status="failed", updated_at__gte=window
        ).count(),
        "signals_failed_recent": NotificationOutbox.objects.filter(
            status="failed", finished_at__gte=window
        ).count(),
    }
    queues.update(recent)
    alerts += [key for key, count in recent.items() if count]
    alerts += [name for name in ("mail_failed_recent", "mail_uncertain_recent") if queues[name]]
    alerts += [
        name
        for name in ("access_request_mail_failed_recent", "access_request_mail_uncertain_recent")
        if queues[name]
    ]
    if (
        queues["access_request_mail_oldest_due_seconds"] is not None
        and queues["access_request_mail_oldest_due_seconds"] > settings.OPS_BACKLOG_SECONDS
    ):
        alerts.append("access_request_mail_backlog")
    if (
        queues["mail_oldest_due_seconds"] is not None
        and queues["mail_oldest_due_seconds"] > settings.OPS_BACKLOG_SECONDS
    ):
        alerts.append("mail_backlog")
    if (
        queues["jobs_oldest_pending_seconds"] is not None
        and queues["jobs_oldest_pending_seconds"] > settings.OPS_BACKLOG_SECONDS
    ):
        alerts.append("jobs_backlog")
    if (
        queues["signals_oldest_pending_seconds"] is not None
        and queues["signals_oldest_pending_seconds"] > settings.OPS_BACKLOG_SECONDS
    ):
        alerts.append("signals_backlog")
    if (
        settings.OPS_DISK_MIN_FREE_BYTES
        and resources["disk_free_bytes"] is not None
        and resources["disk_free_bytes"] < settings.OPS_DISK_MIN_FREE_BYTES
    ):
        alerts.append("private_storage_low")
    if (
        settings.OPS_MEMORY_MAX_PERCENT
        and resources["memory_used_bytes"] is not None
        and resources["memory_limit_bytes"] is not None
        and resources["memory_used_bytes"] * 100
        >= resources["memory_limit_bytes"] * settings.OPS_MEMORY_MAX_PERCENT
    ):
        alerts.append("worker_memory_high")
    return {
        "resources": resources,
        "thresholds": thresholds,
        "ready": all(deps.values()),
        "dependencies": deps,
        "workers": workers,
        "queues": queues,
        "alerts": alerts,
    }
