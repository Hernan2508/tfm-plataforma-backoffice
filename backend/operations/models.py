"""Durable private work references; no business values or credentials in job metadata."""

import uuid

from django.conf import settings
from django.db import models

from access import clock


class OperationJob(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    master_id = models.UUIDField()
    request_id = models.UUIDField()
    correlation_id = models.UUIDField(default=uuid.uuid4)
    payload_hash = models.CharField(max_length=64)
    kind = models.CharField(
        max_length=12, choices=[(v, v) for v in ("import", "validate", "export")]
    )
    context = models.JSONField(default=dict)
    actor_epoch = models.PositiveIntegerField()
    status = models.CharField(
        max_length=12,
        default="queued",
        choices=[(v, v) for v in ("queued", "running", "succeeded", "failed", "cancelled")],
    )
    revision = models.PositiveBigIntegerField(default=0)
    phase = models.CharField(
        max_length=16,
        default="queued",
        choices=[(v, v) for v in ("queued", "preparing", "processing", "finalizing", "done")],
    )
    completed = models.PositiveIntegerField(default=0)
    total = models.PositiveIntegerField(null=True)
    cancel_requested = models.BooleanField(default=False)
    result = models.JSONField(null=True)
    error_code = models.CharField(max_length=32, blank=True)
    claim_token = models.UUIDField(null=True)
    lease_until = models.DateTimeField(null=True)
    attempts = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(default=clock.now)
    updated_at = models.DateTimeField(default=clock.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["owner", "request_id"], name="job_owner_request_unique")
        ]
        indexes = [models.Index(fields=["status", "created_at"], name="job_status_created_idx")]


class JobArtifact(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    job = models.ForeignKey(OperationJob, on_delete=models.PROTECT, related_name="artifacts")
    kind = models.CharField(max_length=8, choices=[("input", "input"), ("export", "export")])
    format = models.CharField(max_length=4)
    private_path = models.TextField()
    sha256 = models.CharField(max_length=64)
    byte_count = models.PositiveBigIntegerField()
    created_at = models.DateTimeField(default=clock.now)
    expires_at = models.DateTimeField(null=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["job", "kind"], name="job_artifact_kind_unique")
        ]


class WorkerHeartbeat(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    role = models.CharField(max_length=16)
    state = models.CharField(max_length=16, default="idle")
    seen_at = models.DateTimeField(default=clock.now)
    progressed_at = models.DateTimeField(null=True)
    operation = models.CharField(max_length=32, blank=True)


class IdempotencyReceipt(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    operation = models.CharField(max_length=64)
    request_id = models.UUIDField()
    payload_hash = models.CharField(max_length=64)
    result = models.JSONField(default=dict)
    created_at = models.DateTimeField(default=clock.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["owner", "operation", "request_id"], name="receipt_owner_op_request_unique"
            )
        ]


class JobScheduler(models.Model):
    id = models.PositiveSmallIntegerField(primary_key=True, default=1, editable=False)
    next_turn = models.PositiveBigIntegerField(default=0)


class JobOwnerTurn(models.Model):
    # Operational identity only: no User FK/key-share lock under the global claim lock.
    owner_id = models.UUIDField(primary_key=True, editable=False)
    ready_turn = models.PositiveBigIntegerField(null=True, unique=True)
