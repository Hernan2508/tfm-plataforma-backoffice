"""Discard unpublished work without deleting the original or historical records."""

from django.db import transaction

from access.audit import audited_operation
from access.errors import AccessError

from .authorization import can_discard, draft_access
from .events import record_event
from .models import ImportPreview
from .validation import expected_revision


@audited_operation("master.draft.discard")
@transaction.atomic
def discard_draft(context, master_id, draft_id, data):
    actor, master, draft = draft_access(
        context, master_id, draft_id, "masters.edit", write=True, expected=data["expected_revision"]
    )
    if not can_discard(actor, master, "masters.edit"):
        raise AccessError("permission_denied", 403)
    draft.status = "discarded"
    draft.revision += 1
    draft.validated_revision = None
    draft.save(update_fields=["status", "revision", "validated_revision"])
    record_event(context, actor, master, "master.draft.discard", draft=draft)


@audited_operation("master.import.discard")
@transaction.atomic
def discard_import(context, master_id, draft_id, import_id, data):
    actor, master, draft = draft_access(
        context,
        master_id,
        draft_id,
        "masters.import",
        write=True,
        expected=data["expected_draft_revision"],
    )
    if not can_discard(actor, master, "masters.import"):
        raise AccessError("permission_denied", 403)
    preview = ImportPreview.objects.select_for_update().filter(pk=import_id, draft=draft).first()
    if preview is None:
        raise AccessError("not_found", 404)
    if preview.status != "preview":
        raise AccessError("conflict", 409)
    expected_revision(preview.revision, data["expected_revision"])
    preview.status = "discarded"
    preview.revision += 1
    preview.save(update_fields=["status", "revision"])
    record_event(context, actor, master, "master.import.discard", draft=draft, preview=preview)
