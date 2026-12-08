"""Aggregate SELECTs executed through manage.py shell; no work is processed."""

import json
from datetime import timedelta

from access import clock
from access.models import AccessRequestMail, MailDelivery, RecoveryRequest
from django.db import connection, transaction
from notifications.models import NotificationOutbox
from operations.models import OperationJob

with transaction.atomic():
    with connection.cursor() as cursor:
        cursor.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
    now = clock.now()
    horizon = now + timedelta(seconds=60)
    counts = {}
    for label, model in (
        ("mail", MailDelivery),
        ("access_request_mail", AccessRequestMail),
    ):
        counts[label + "_sending"] = model.objects.filter(status="sending").count()
        pending = model.objects.filter(status__in=["pending", "retry"])
        counts[label + "_due"] = pending.filter(next_attempt_at__lte=now).count()
        counts[label + "_eligible_within_60s"] = pending.filter(
            next_attempt_at__lte=horizon
        ).count()
    counts["recovery_pending"] = RecoveryRequest.objects.filter(
        status="pending"
    ).count()
    counts["jobs_running"] = OperationJob.objects.filter(status="running").count()
    # All queued jobs are immediately eligible; there is no scheduled-at field.
    counts["jobs_queued_eligible"] = OperationJob.objects.filter(
        status="queued"
    ).count()
    counts["signals_running"] = NotificationOutbox.objects.filter(
        status="running"
    ).count()
    counts["signals_pending_eligible"] = NotificationOutbox.objects.filter(
        status="pending", available_at__lte=horizon
    ).count()
    print(
        json.dumps(
            {
                "observed_at": now.isoformat(),
                "horizon_until": horizon.isoformat(),
                "horizon_seconds": 60,
                "counts": counts,
                "quiescent": not any(counts.values()),
            }
        )
    )
