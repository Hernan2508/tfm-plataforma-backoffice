"""Private persistent notices, separate from access/security audit history."""

import uuid

from django.conf import settings
from django.db import models

from access import clock


class Notification(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    event_id = models.UUIDField(db_index=True, editable=False)
    kind = models.CharField(
        max_length=32,
        choices=[
            (kind, kind)
            for kind in (
                "profile.updated",
                "profile.photo.updated",
                "profile.photo.removed",
                "master.published",
                "invitation.requested",
                "access_request.received",
            )
        ],
    )
    title = models.CharField(max_length=100)
    message = models.CharField(max_length=250)
    target_url = models.CharField(max_length=160, default="/profile")
    resource_id = models.UUIDField(null=True, editable=False)
    access_request = models.ForeignKey(
        "access.AccessRequest", null=True, on_delete=models.PROTECT, related_name="notices"
    )
    created_at = models.DateTimeField(default=clock.now)
    read_at = models.DateTimeField(null=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        constraints = [
            models.UniqueConstraint(fields=["event_id", "owner"], name="notice_event_owner_unique"),
            models.CheckConstraint(
                condition=(
                    models.Q(
                        kind="access_request.received",
                        access_request__isnull=False,
                        resource_id__isnull=True,
                    )
                    | (
                        ~models.Q(kind="access_request.received")
                        & models.Q(access_request__isnull=True)
                    )
                ),
                name="notice_access_request_typed",
            ),
        ]
        indexes = [
            models.Index(fields=["owner", "-created_at", "-id"], name="notice_owner_created_idx"),
            models.Index(
                fields=["owner"],
                condition=models.Q(read_at__isnull=True),
                name="notice_owner_unread_idx",
            ),
        ]


def default_preferences():
    return {
        "profile_updates": True,
        "invitations": True,
        "master_publications": True,
        "grouping": True,
    }


class NotificationPreference(models.Model):
    owner = models.OneToOneField(
        settings.AUTH_USER_MODEL, primary_key=True, on_delete=models.PROTECT
    )
    revision = models.PositiveBigIntegerField(default=0)
    preferences = models.JSONField(default=default_preferences)


class NotificationOutbox(models.Model):
    event_id = models.UUIDField(primary_key=True, editable=False)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.PROTECT)
    kind = models.CharField(max_length=32)
    reference = models.JSONField(default=dict)
    fingerprint = models.CharField(max_length=64)
    status = models.CharField(max_length=16, default="pending")
    attempts = models.PositiveIntegerField(default=0)
    available_at = models.DateTimeField(default=clock.now)
    claim_token = models.UUIDField(null=True)
    lease_until = models.DateTimeField(null=True)
    created_at = models.DateTimeField(default=clock.now)
    finished_at = models.DateTimeField(null=True)
    error_code = models.CharField(max_length=32, blank=True)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=(
                    models.Q(kind="access_request.received", actor__isnull=True)
                    | (~models.Q(kind="access_request.received") & models.Q(actor__isnull=False))
                ),
                name="outbox_actor_kind_typed",
            )
        ]
        indexes = [models.Index(fields=["status", "available_at"], name="outbox_status_due_idx")]


class InboxState(models.Model):
    owner = models.OneToOneField(
        settings.AUTH_USER_MODEL, primary_key=True, on_delete=models.PROTECT
    )
    revision = models.PositiveBigIntegerField(default=0)
    stream_lease = models.UUIDField(null=True)
    stream_until = models.DateTimeField(null=True, db_index=True)
    stream_process = models.UUIDField(null=True)


class InboxChange(models.Model):
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    outbox = models.ForeignKey(NotificationOutbox, on_delete=models.PROTECT)
    revision = models.PositiveBigIntegerField()
    created_at = models.DateTimeField(default=clock.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["owner", "revision"], name="inbox_owner_revision_unique"
            ),
            models.UniqueConstraint(fields=["owner", "outbox"], name="inbox_owner_event_unique"),
        ]
