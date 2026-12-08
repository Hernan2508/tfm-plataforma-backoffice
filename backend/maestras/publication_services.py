"""Responsible-only immutable version publication with payload-bound retries."""

from django.db import transaction
from django.db.models import Max

from access.audit import audited_operation
from access.errors import AccessError
from access.validation import bounded_text, identifier
from notifications.services import publish_master_notice

from .authorization import draft_access, master_access
from .draft_services import refresh_validation, stamp_update
from .events import record_event
from .impact_queries import require_publication_compatibility
from .models import Version, VersionRow
from .quality_rules import descriptor, uses_current_rules
from .validation import fingerprint, period_value


@audited_operation("master.version.publish")
@transaction.atomic
def publish_draft(context, master_id, draft_id, data):
    actor, master = master_access(context, master_id, "masters.publish", write=True)
    if not master.responsibility_designations.filter(
        responsible_id=actor.pk, ended_at__isnull=True
    ).exists():
        raise AccessError(
            "permission_denied", 403, "La publicación corresponde al responsable vigente."
        )
    request_id = identifier(data["request_id"])
    digest = fingerprint(
        {"actor": str(actor.pk), "master": str(master.pk), "draft": str(draft_id), "data": data}
    )
    previous = Version.objects.select_related("schema").filter(request_id=request_id).first()
    if previous:
        if previous.request_fingerprint != digest:
            raise AccessError("conflict", 409)
        return previous
    actor, master, draft = draft_access(
        context,
        master_id,
        draft_id,
        "masters.publish",
        write=True,
        expected=data["expected_revision"],
    )
    if period_value(data["period"], master.kind) != draft.period:
        raise AccessError("validation_error", 400, "El periodo no coincide con el borrador.")
    if uses_current_rules(draft.schema.fields) and (
        draft.quality_snapshot is None
        or draft.quality_snapshot.rules != descriptor(draft.schema.fields)
    ):
        raise AccessError(
            "conflict", 409, "Las reglas cambiaron; valida el borrador antes de publicar."
        )
    refresh_validation(draft)
    if draft.validated_revision != draft.revision or not draft.validation_summary["is_valid"]:
        raise AccessError("conflict", 409, "Valida la revisión vigente antes de publicar.")
    require_publication_compatibility(master, draft.schema.fields)
    number = (
        Version.objects.filter(master=master, period=draft.period).aggregate(
            maximum=Max("version_number")
        )["maximum"]
        or 0
    ) + 1
    version = Version.objects.create(
        master=master,
        period=draft.period,
        schema=draft.schema,
        version_number=number,
        source_draft=draft,
        source_revision=draft.revision,
        row_count=draft.validation_summary["row_count"],
        published_by_id=actor.pk,
        reason=bounded_text(data["reason"], 1000),
        request_id=request_id,
        request_fingerprint=digest,
        validation_summary=draft.validation_summary,
        quality_snapshot=draft.quality_snapshot,
    )
    VersionRow.objects.bulk_create(
        [
            VersionRow(version=version, row_id=row.row_id, values=row.values, key_hash=row.key_hash)
            for row in draft.rows.order_by("pk").iterator()
        ],
        batch_size=500,
    )
    draft.status = "published"
    stamp_update(draft, actor)
    draft.save(update_fields=["status", "validation_summary", "updated_at", "updated_by"])
    audit = record_event(
        context, actor, master, "master.version.publish", draft=draft, version=version
    )
    publish_master_notice(
        context,
        event_id=audit.pk,
        resource_id=master.pk,
        scope_id=master.scope_id,
        version_id=version.pk,
    )
    return version
