"""Accountless access requests; private payloads never become public identities."""

import uuid

from django.db import models

from . import clock


class AccessRequest(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    submission_id = models.UUIDField(unique=True, editable=False)
    revision = models.PositiveIntegerField(default=1)
    status = models.CharField(max_length=24, default="awaiting_verification")
    email_hash = models.CharField(max_length=64, db_index=True)
    encrypted_payload = models.BinaryField()
    payload_hash = models.CharField(max_length=64)
    created_at = models.DateTimeField(default=clock.now)
    expires_at = models.DateTimeField()
    verified_at = models.DateTimeField(null=True)
    decided_at = models.DateTimeField(null=True)
    decided_by = models.ForeignKey(
        "access.User", null=True, on_delete=models.PROTECT, related_name="+"
    )
    approved_user = models.ForeignKey(
        "access.User", null=True, on_delete=models.PROTECT, related_name="+"
    )
    encrypted_decision = models.BinaryField(default=bytes)
    notice_event_id = models.UUIDField(default=uuid.uuid4, unique=True, editable=False)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=models.Q(
                    status__in=[
                        "awaiting_verification",
                        "pending_review",
                        "approved",
                        "rejected",
                        "expired",
                    ]
                ),
                name="access_request_status_valid",
            ),
            models.CheckConstraint(
                condition=models.Q(revision__gte=1, revision__lte=2147483647),
                name="access_request_revision_range",
            ),
            models.CheckConstraint(
                condition=(
                    models.Q(
                        status__in=["awaiting_verification", "expired"],
                        verified_at__isnull=True,
                        decided_at__isnull=True,
                        decided_by__isnull=True,
                        approved_user__isnull=True,
                    )
                    | models.Q(
                        status="pending_review",
                        verified_at__isnull=False,
                        decided_at__isnull=True,
                        decided_by__isnull=True,
                        approved_user__isnull=True,
                    )
                    | models.Q(
                        status="approved",
                        verified_at__isnull=False,
                        decided_at__isnull=False,
                        decided_by__isnull=False,
                        approved_user__isnull=False,
                    )
                    | models.Q(
                        status="rejected",
                        verified_at__isnull=False,
                        decided_at__isnull=False,
                        decided_by__isnull=False,
                        approved_user__isnull=True,
                    )
                ),
                name="access_request_state_coherent",
            ),
        ]
        indexes = [
            models.Index(fields=["status", "-created_at", "-id"], name="access_request_queue_idx")
        ]


class AccessRequestArea(models.Model):
    request = models.ForeignKey(
        AccessRequest, on_delete=models.PROTECT, related_name="requested_area_rows"
    )
    area = models.ForeignKey("access.Area", on_delete=models.PROTECT)
    approved = models.BooleanField(default=False)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["request", "area"], name="access_request_area_unique")
        ]


class AccessRequestVerification(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    request = models.ForeignKey(
        AccessRequest, on_delete=models.PROTECT, related_name="verifications"
    )
    generation = models.PositiveIntegerField()
    digest = models.CharField(max_length=64, unique=True)
    payload_hash = models.CharField(max_length=64)
    expires_at = models.DateTimeField()
    consumed_at = models.DateTimeField(null=True)
    revoked_at = models.DateTimeField(null=True)
    created_at = models.DateTimeField(default=clock.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["request", "generation"], name="access_request_generation_unique"
            )
        ]


class AccessRequestEmailSlot(models.Model):
    email_hash = models.CharField(max_length=64, primary_key=True)
    active_request = models.ForeignKey(AccessRequest, null=True, on_delete=models.PROTECT)
    last_sent_at = models.DateTimeField(null=True)


class AccessRequestMail(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    verification = models.OneToOneField(
        AccessRequestVerification, on_delete=models.PROTECT, related_name="delivery"
    )
    transport = models.CharField(max_length=8)
    status = models.CharField(max_length=16, default="pending")
    error_code = models.CharField(max_length=32, blank=True)
    created_at = models.DateTimeField(default=clock.now)
    attempt_started_at = models.DateTimeField(null=True)
    accepted_at = models.DateTimeField(null=True)
    encrypted_payload = models.BinaryField(default=bytes)
    attempts = models.PositiveIntegerField(default=0)
    next_attempt_at = models.DateTimeField(default=clock.now)
    correlation_id = models.UUIDField(default=uuid.uuid4)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=models.Q(transport__in=["capture", "gmail"]),
                name="access_request_mail_transport",
            ),
            models.CheckConstraint(
                condition=models.Q(
                    status__in=[
                        "pending",
                        "retry",
                        "captured",
                        "failed",
                        "sending",
                        "sent",
                        "blocked",
                        "uncertain",
                    ]
                ),
                name="access_request_mail_status",
            ),
            models.CheckConstraint(
                condition=models.Q(attempts__lte=5), name="access_request_mail_attempts"
            ),
        ]
        indexes = [
            models.Index(fields=["status", "next_attempt_at"], name="access_request_mail_due_idx")
        ]
