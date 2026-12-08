"""Private, immutable PSI loads and their original archive."""

import uuid

from django.conf import settings
from django.db import models


class PretemporalLoad(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    filename = models.CharField(max_length=180)
    sha256 = models.CharField(max_length=64)
    created_at = models.DateTimeField(auto_now_add=True)
    headers = models.JSONField()
    files = models.PositiveIntegerField()
    counts = models.JSONField()
    # Separate reads always defer archive bytes; original and rows commit atomically.
    archive = models.BinaryField(editable=False)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["owner", "sha256"], name="pretemporal_owner_sha")
        ]
        indexes = [models.Index(fields=["owner", "-created_at"], name="pretemporal_owner_created")]


class PretemporalRow(models.Model):
    load = models.ForeignKey(PretemporalLoad, on_delete=models.CASCADE, related_name="rows")
    position = models.PositiveIntegerField()
    ticket = models.CharField(max_length=255)
    category = models.CharField(max_length=16)
    source_file = models.CharField(max_length=240)
    source_row = models.PositiveIntegerField()
    values = models.JSONField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["load", "position"], name="pretemporal_row_position")
        ]
        indexes = [
            models.Index(fields=["load", "category", "position"], name="pretemporal_category_rows")
        ]


class WorkloadBatch(models.Model):
    """Immutable grouping of original PSI positions and the exact Backs reference."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    load = models.ForeignKey(
        PretemporalLoad, on_delete=models.PROTECT, related_name="workload_batches"
    )
    source = models.JSONField()
    identity = models.CharField(max_length=64)
    created_at = models.DateTimeField(auto_now_add=True)
    counts = models.JSONField()
    received_counts = models.JSONField()
    groups = models.JSONField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["load", "identity"], name="workload_load_source_unique")
        ]
        indexes = [models.Index(fields=["load", "-created_at"], name="workload_load_created")]
