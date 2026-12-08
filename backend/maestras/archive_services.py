"""Withdraw catalog entries while preserving originals, rows and historical references."""

from django.db import transaction

from access import clock
from access.audit import audited_operation
from access.errors import AccessError
from access.validation import bounded_text

from .authorization import can_discard, master_access
from .events import record_event
from .models import SourceFile, Version
from .validation import expected_revision


def archive(context, master_id, resource_id, data, model, action):
    actor, master = master_access(context, master_id, "masters.edit", write=True)
    if not can_discard(actor, master, "masters.edit"):
        raise AccessError("permission_denied", 403)
    expected_revision(master.revision, data.get("expected_revision"))
    reason = bounded_text(data.get("reason"), 500)
    if data.get("confirmation") != "ELIMINAR" or len(reason) < 10 or "\x00" in reason:
        raise AccessError("validation_error")
    value = model.objects.select_for_update().filter(pk=resource_id, master=master).first()
    if value is None:
        raise AccessError("not_found", 404)
    if value.archived_at is not None:
        raise AccessError("conflict", 409, "El documento ya fue retirado.")
    value.archived_at, value.archived_by_id, value.archive_reason = clock.now(), actor.pk, reason
    value.save(update_fields=["archived_at", "archived_by", "archive_reason"])
    master.revision += 1
    master.save(update_fields=["revision"])
    record_event(
        context,
        actor,
        master,
        action,
        version=value if model is Version else None,
        details={"resource_id": str(value.pk), "reason": reason},
    )


@audited_operation("master.source.archive")
@transaction.atomic
def archive_source(context, master_id, source_id, data):
    archive(context, master_id, source_id, data, SourceFile, "master.source.archive")


@audited_operation("master.version.archive")
@transaction.atomic
def archive_version(context, master_id, version_id, data):
    archive(context, master_id, version_id, data, Version, "master.version.archive")
