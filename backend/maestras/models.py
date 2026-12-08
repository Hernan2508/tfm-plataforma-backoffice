"""Versioned master data and isolated editable import staging."""

import uuid

from django.conf import settings
from django.db import models

from access import clock


class Maestra(models.Model):
    resource = models.OneToOneField("access.Master", primary_key=True, on_delete=models.PROTECT)
    scope_id = models.UUIDField(editable=False)
    kind = models.CharField(
        max_length=32, choices=[(k, k) for k in ("matriz_unica", "backs_agrupados", "personal")]
    )
    revision = models.PositiveIntegerField(default=0)
    synthetic = models.BooleanField(default=True)
    responsible = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.PROTECT)
    initial_schema = models.ForeignKey(
        "SchemaSnapshot", null=True, on_delete=models.PROTECT, related_name="+"
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["scope_id", "kind", "synthetic"], name="master_kind_scope_origin_unique"
            )
        ]


class ResponsibilityAssignment(models.Model):
    master = models.ForeignKey(Maestra, on_delete=models.PROTECT)
    responsible = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.PROTECT, related_name="+"
    )
    assigned_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+"
    )
    assigned_at = models.DateTimeField(default=clock.now)


class ResponsibilityDesignation(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    master = models.ForeignKey(
        Maestra, on_delete=models.PROTECT, related_name="responsibility_designations"
    )
    responsible = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+"
    )
    assigned_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.PROTECT, related_name="+"
    )
    assigned_at = models.DateTimeField(null=True)
    ended_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.PROTECT, related_name="+"
    )
    ended_at = models.DateTimeField(null=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["master", "responsible"],
                condition=models.Q(ended_at__isnull=True),
                name="master_responsible_active_unique",
            )
        ]


class QualityRuleSnapshot(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    master = models.ForeignKey(Maestra, on_delete=models.PROTECT)
    fingerprint = models.CharField(max_length=64)
    engine_version = models.PositiveSmallIntegerField(default=1)
    rules = models.JSONField(default=dict)
    created_at = models.DateTimeField(default=clock.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["master", "fingerprint"], name="quality_master_fingerprint_unique"
            )
        ]


class SchemaSnapshot(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    master = models.ForeignKey(Maestra, on_delete=models.PROTECT)
    fields = models.JSONField(default=list)
    created_at = models.DateTimeField(default=clock.now)


class Draft(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    master = models.ForeignKey(Maestra, on_delete=models.PROTECT)
    period = models.CharField(max_length=10)
    quality_snapshot = models.ForeignKey(
        QualityRuleSnapshot, null=True, on_delete=models.PROTECT, related_name="+"
    )
    schema = models.ForeignKey(SchemaSnapshot, on_delete=models.PROTECT)
    revision = models.PositiveIntegerField(default=0)
    status = models.CharField(max_length=16, default="draft")
    validated_revision = models.PositiveIntegerField(null=True)
    validation_summary = models.JSONField(default=dict)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(default=clock.now)
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.PROTECT, related_name="+"
    )
    updated_at = models.DateTimeField(null=True)
    source = models.ForeignKey(
        "SourceFile", null=True, on_delete=models.PROTECT, related_name="derived_drafts"
    )
    base_version = models.ForeignKey(
        "Version", null=True, on_delete=models.PROTECT, related_name="derived_drafts"
    )

    class Meta:
        indexes = [models.Index(fields=["master", "period", "created_at"])]


class Version(models.Model):
    archived_at = models.DateTimeField(null=True)
    archived_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.PROTECT, related_name="+"
    )
    archive_reason = models.CharField(max_length=500, default="", db_default="")
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    master = models.ForeignKey(Maestra, on_delete=models.PROTECT)
    period = models.CharField(max_length=10)
    quality_snapshot = models.ForeignKey(
        QualityRuleSnapshot, null=True, on_delete=models.PROTECT, related_name="+"
    )
    schema = models.ForeignKey(SchemaSnapshot, on_delete=models.PROTECT)
    version_number = models.PositiveIntegerField()
    source_draft = models.ForeignKey(Draft, on_delete=models.PROTECT)
    source_revision = models.PositiveIntegerField()
    row_count = models.PositiveIntegerField()
    published_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    published_at = models.DateTimeField(default=clock.now)
    reason = models.CharField(max_length=1000)
    request_id = models.UUIDField(unique=True)
    request_fingerprint = models.CharField(max_length=64)
    validation_summary = models.JSONField(default=dict)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["master", "period", "version_number"], name="master_period_version_unique"
            )
        ]


class ValueRow(models.Model):
    row_id = models.UUIDField(default=uuid.uuid4, editable=False)
    values = models.JSONField(default=dict)
    key_hash = models.CharField(max_length=64)

    class Meta:
        abstract = True


class DraftRow(ValueRow):
    draft = models.ForeignKey(Draft, on_delete=models.CASCADE, related_name="rows")

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["draft", "row_id"], name="draft_row_identity_unique"),
            models.UniqueConstraint(fields=["draft", "key_hash"], name="draft_business_key_unique"),
        ]


class VersionRow(ValueRow):
    version = models.ForeignKey(Version, on_delete=models.PROTECT, related_name="rows")

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["version", "row_id"], name="version_row_identity_unique"
            ),
            models.UniqueConstraint(
                fields=["version", "key_hash"], name="version_business_key_unique"
            ),
        ]


class SourceFile(models.Model):
    archived_at = models.DateTimeField(null=True)
    archived_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.PROTECT, related_name="+"
    )
    archive_reason = models.CharField(max_length=500, default="", db_default="")
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    master = models.ForeignKey(Maestra, on_delete=models.PROTECT)
    name = models.CharField(max_length=255)
    period = models.CharField(max_length=10)
    original_period = models.CharField(max_length=8, null=True)
    sha256 = models.CharField(max_length=64)
    format = models.CharField(max_length=4)
    original_path = models.TextField()
    schema = models.ForeignKey(SchemaSnapshot, on_delete=models.PROTECT)
    status = models.CharField(max_length=24, default="available")
    row_count = models.PositiveIntegerField(default=0)
    period_override = models.CharField(max_length=10, null=True)
    diagnostics = models.JSONField(default=list)
    corrections = models.JSONField(default=list)
    registered_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.PROTECT, related_name="+"
    )
    registered_at = models.DateTimeField(null=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["master", "period", "sha256"], name="master_source_fingerprint_unique"
            )
        ]


class ImportPreview(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    draft = models.ForeignKey(Draft, on_delete=models.PROTECT)
    source = models.ForeignKey(SourceFile, on_delete=models.PROTECT, null=True)
    quality_snapshot = models.ForeignKey(
        QualityRuleSnapshot, null=True, on_delete=models.PROTECT, related_name="+"
    )
    schema = models.ForeignKey(SchemaSnapshot, on_delete=models.PROTECT)
    draft_revision = models.PositiveIntegerField()
    revision = models.PositiveIntegerField(default=0)
    status = models.CharField(max_length=24, default="preview")
    mode = models.CharField(max_length=8, default="replace")
    summary = models.JSONField(default=dict)
    diagnostics = models.JSONField(default=list)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(default=clock.now)
    confirm_request_id = models.UUIDField(null=True, unique=True)
    confirm_fingerprint = models.CharField(max_length=64, blank=True)
    original_path = models.TextField(blank=True)
    original_sha256 = models.CharField(max_length=64, blank=True)


class ImportRow(ValueRow):
    preview = models.ForeignKey(ImportPreview, on_delete=models.PROTECT, related_name="rows")
    source_row = models.PositiveIntegerField()
    locally_created = models.BooleanField(default=False)
    original_values = models.JSONField(default=dict)
    retired = models.BooleanField(default=False)
    diagnostics = models.JSONField(default=list)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["preview", "row_id"], name="import_row_identity_unique")
        ]
        indexes = [models.Index(fields=["preview", "key_hash"])]


class RowBatchReceipt(models.Model):
    request_id = models.UUIDField(primary_key=True)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    draft = models.ForeignKey(Draft, on_delete=models.PROTECT)
    preview = models.ForeignKey(ImportPreview, null=True, on_delete=models.PROTECT)
    fingerprint = models.CharField(max_length=64)
    result = models.JSONField()
    created_at = models.DateTimeField(default=clock.now)


class FieldDependency(models.Model):
    master = models.ForeignKey(Maestra, on_delete=models.PROTECT)
    field_id = models.UUIDField()
    consumer_code = models.CharField(max_length=100)
    active = models.BooleanField(default=True)


class MasterEvent(models.Model):
    audit = models.OneToOneField("access.AuditEvent", primary_key=True, on_delete=models.PROTECT)
    master = models.ForeignKey(Maestra, on_delete=models.PROTECT)
    draft = models.ForeignKey(Draft, null=True, on_delete=models.PROTECT)
    version = models.ForeignKey(Version, null=True, on_delete=models.PROTECT)
    preview = models.ForeignKey(ImportPreview, null=True, on_delete=models.PROTECT)
    occurred_at = models.DateTimeField(default=clock.now)
