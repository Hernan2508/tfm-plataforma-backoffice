"""Finite whitelist metrics; no SQL text, parameters, bodies, identifiers or exceptions."""

import json
import logging
import time
from contextlib import contextmanager

from django.conf import settings
from django.db import connection


@contextmanager
def measured(operation):
    allowed = {
        "jobs.process",
        "job.import",
        "job.validate",
        "job.export",
        "signals.distribute",
        "metadata.read",
        "accounts.list",
        "masters.versions.list",
        "masters.facets.read",
        "scheduler.claim",
    }
    if operation not in allowed:
        raise ValueError("Unknown metric operation")
    metrics = {
        "operation": operation,
        "queries": 0,
        "database_ms": 0.0,
        "max_query_ms": 0.0,
        "status": "ok",
    }
    start = time.monotonic()

    def wrapper(execute, sql, params, many, context):
        before = time.monotonic()
        try:
            return execute(sql, params, many, context)
        finally:
            metrics["queries"] += 1
            elapsed = (time.monotonic() - before) * 1000
            metrics["database_ms"] += elapsed
            metrics["max_query_ms"] = max(metrics["max_query_ms"], elapsed)

    try:
        with connection.execute_wrapper(wrapper):
            yield metrics
    except BaseException:
        metrics["status"] = "failed"
        raise
    finally:
        metrics["elapsed_ms"] = round((time.monotonic() - start) * 1000, 2)
        metrics["database_ms"] = round(metrics["database_ms"], 2)
        metrics["max_query_ms"] = round(metrics["max_query_ms"], 2)
        metrics["slow"] = (
            metrics["elapsed_ms"] >= settings.OPS_SLOW_OPERATION_MS
            or metrics["max_query_ms"] >= settings.OPS_SLOW_QUERY_MS
        )
        logger = logging.getLogger("operations")
        (logger.warning if metrics["slow"] else logger.info)(json.dumps(metrics, sort_keys=True))


class OperationalMonitor:
    """Low frequency observations in the existing worker; failures never stop jobs."""

    def __init__(self):
        self.next_check = time.monotonic() + settings.OPS_OBSERVE_INTERVAL_SECONDS
        self.previous_alerts = None

    def tick(self):
        now = time.monotonic()
        if now < self.next_check:
            return
        self.next_check = now + settings.OPS_OBSERVE_INTERVAL_SECONDS
        from .health import operational_snapshot

        try:
            state = operational_snapshot()
            alerts = tuple(sorted(state["alerts"]))
            payload = {
                "event": "operations.health",
                "ready": state["ready"],
                "alerts": alerts,
                "changed": self.previous_alerts != alerts,
                "queues": state["queues"],
                "resources": state["resources"],
            }
            self.previous_alerts = alerts
        except Exception:
            payload = {
                "event": "operations.health",
                "ready": False,
                "alerts": ["observation_failed"],
            }
        logger = logging.getLogger("operations")
        (logger.warning if payload["alerts"] else logger.info)(json.dumps(payload, sort_keys=True))


def job_log(job, state):
    if state not in {"running", "succeeded", "failed", "cancelled"}:
        return
    # IDs appear only in event logs, never as unbounded metric labels.
    logging.getLogger("operations").info(
        json.dumps(
            {
                "event": "job.state",
                "operation": "job." + job.kind,
                "state": state,
                "correlation_id": str(job.correlation_id),
                "job_id": str(job.pk),
                "error_code": job.error_code or None,
            },
            sort_keys=True,
        )
    )
