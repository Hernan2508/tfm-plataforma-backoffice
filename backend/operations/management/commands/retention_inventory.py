"""Inventory only: no corporate deadlines invented and no deletion implemented."""

import json

from django.core.management.base import BaseCommand

from notifications.models import InboxChange, Notification, NotificationOutbox
from operations.models import IdempotencyReceipt, JobArtifact, OperationJob, WorkerHeartbeat


class Command(BaseCommand):
    help = "Inventario de retención por clase. Exclusivamente dry-run; nunca purga historia."

    def add_arguments(self, parser):
        parser.add_argument("--dry-run", action="store_true", required=True)
        parser.add_argument("--json", action="store_true")

    def handle(self, *args, **options):
        from access import clock

        models = {
            "jobs": OperationJob,
            "artifacts": JobArtifact,
            "idempotency_receipts": IdempotencyReceipt,
            "heartbeats": WorkerHeartbeat,
            "outbox": NotificationOutbox,
            "inbox_changes": InboxChange,
            "notifications": Notification,
        }
        result = {
            name: {"count": model.objects.count(), "action": "preserve", "deadline": None}
            for name, model in models.items()
        }
        from access.queries import access_retention_counts
        from maestras.public import retention_counts

        for name, count in {**access_retention_counts(), **retention_counts()}.items():
            result[name] = {"count": count, "action": "preserve", "deadline": None}
        result["artifacts"]["expired_downloads"] = JobArtifact.objects.filter(
            kind="export", expires_at__lte=clock.now()
        ).count()
        self.stdout.write(
            json.dumps(
                {"dry_run": True, "classes": result, "business_history": "preserve"}, sort_keys=True
            )
        )
