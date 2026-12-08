"""Resource ownership and fresh scoped authorization for every operation."""

from access.authorization import has, require
from access.context import resolve_actor
from access.errors import AccessError
from access.queries import master_resource, roles_in_area

from .models import Draft, FieldDependency, ImportPreview, Maestra, Version
from .quality_rules import descriptor, uses_current_rules
from .validation import active_fields, expected_revision


def can_view_activity(actor_id, scope_id):
    return actor_id is not None and roles_in_area(scope_id, [actor_id]).get(actor_id) in (
        "administrator",
        "supervisor",
    )


def can_discard(actor, master, capability):
    role = roles_in_area(master.scope_id, [actor.pk]).get(actor.pk)
    return (
        role in {"administrator", "supervisor"}
        or role == "operator"
        and master.responsibility_designations.filter(
            responsible_id=actor.pk, ended_at__isnull=True
        ).exists()
    ) and has(actor, capability, master.scope_id, master.pk)


def can_publish(context, master_id, draft_id):
    actor, master, draft = draft_access(context, master_id, draft_id)
    return (
        draft.status == "draft"
        and (
            not uses_current_rules(draft.schema.fields)
            or draft.quality_snapshot is not None
            and draft.quality_snapshot.rules == descriptor(draft.schema.fields)
        )
        and draft.validated_revision == draft.revision
        and draft.validation_summary.get("is_valid") is True
        and has(actor, "masters.publish", master.scope_id, master.pk)
        and master.responsibility_designations.filter(
            responsible_id=actor.pk, ended_at__isnull=True
        ).exists()
        and not FieldDependency.objects.filter(master=master, active=True)
        .exclude(field_id__in=[field["id"] for field in active_fields(draft.schema.fields)])
        .exists()
    )


def master_access(context, master_id, capability="masters.read", *, write=False):
    actor = resolve_actor(context, for_update=write)
    queryset = Maestra.objects.select_for_update() if write else Maestra.objects
    master = queryset.filter(pk=master_id).first()
    if master is None:
        raise AccessError("not_found", 404)
    resource = master_resource(master.pk)
    if resource is None or resource["scope_id"] != master.scope_id:
        raise RuntimeError("Master resource scope invariant violated")
    require(actor, capability, master.scope_id, master.pk, hidden=True)
    if capability != "masters.read":
        require(actor, "masters.read", master.scope_id, master.pk, hidden=True)
    return actor, master


def draft_access(
    context, master_id, draft_id, capability="masters.read", *, write=False, expected=None
):
    actor, master = master_access(context, master_id, capability, write=write)
    queryset = Draft.objects.exclude(status="discarded").select_related("schema")
    if write:
        queryset = queryset.select_for_update(of=("self",))
    draft = queryset.filter(pk=draft_id, master=master).first()
    if draft is None:
        raise AccessError("not_found", 404)
    if write:
        if draft.status != "draft":
            raise AccessError("conflict", 409, "La versión publicada es inmutable.")
        expected_revision(draft.revision, expected)
    return actor, master, draft


def import_access(
    context, master_id, draft_id, import_id, *, write=False, expected=None, expected_draft=None
):
    actor, master, draft = draft_access(
        context, master_id, draft_id, "masters.import", write=write, expected=expected_draft
    )
    queryset = ImportPreview.objects.exclude(status="discarded").select_related("schema", "source")
    if write:
        queryset = queryset.select_for_update(of=("self",))
    preview = queryset.filter(pk=import_id, draft=draft).first()
    if preview is None:
        raise AccessError("not_found", 404)
    if write:
        expected_revision(preview.revision, expected)
        expected_revision(draft.revision, preview.draft_revision)
        if preview.status == "confirmed":
            raise AccessError("conflict", 409)
    return actor, master, draft, preview


def version_access(context, master_id, version_id, capability="masters.read"):
    actor, master = master_access(context, master_id, capability)
    version = Version.objects.select_related("schema").filter(pk=version_id, master=master).first()
    if version is None:
        raise AccessError("not_found", 404)
    return actor, master, version
