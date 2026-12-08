"""HTTP adaptation for independent draft/import/publication commands."""

from access.errors import AccessError
from access.http_helpers import operation_context

from . import archive_services, discard_services, draft_services, import_services
from . import representations as dto
from .files import MAX_FILE_BYTES
from .publication_services import publish_draft
from .read_api import route


def responsibility(request, data, master_id):
    return dto.responsibility(
        draft_services.assign_responsible(operation_context(request), master_id, **data)
    ), 200


def create_draft(request, data, master_id):
    return dto.draft(
        draft_services.create_draft(operation_context(request), master_id, data), detail=True
    ), 201


def discard_draft(request, data, master_id):
    discard_services.discard_draft(
        operation_context(request), master_id, route(request, "draft_id"), data
    )
    return None, 204


def archive_source(request, data, master_id):
    archive_services.archive_source(
        operation_context(request), master_id, route(request, "source_id"), data
    )
    return None, 204


def archive_version(request, data, master_id):
    archive_services.archive_version(
        operation_context(request), master_id, route(request, "version_id"), data
    )
    return None, 204


def discard_import(request, data, master_id):
    discard_services.discard_import(
        operation_context(request),
        master_id,
        route(request, "draft_id"),
        route(request, "import_id"),
        data,
    )
    return None, 204


def change_row(request, data, master_id):
    draft, row = draft_services.change_row(
        operation_context(request),
        master_id,
        route(request, "draft_id"),
        data,
        row_id=request.resolver_match.kwargs.get("row_id"),
        remove=request.method == "DELETE",
    )
    if row is None:
        return dto.draft(draft, detail=True), 200
    return {
        "row": dto.row(row, draft.schema.fields),
        "draft_revision": draft.revision,
        "validation_summary": draft.validation_summary,
    }, 201 if request.method == "POST" else 200


def change_field(request, data, master_id):
    draft = draft_services.change_field(
        operation_context(request),
        master_id,
        route(request, "draft_id"),
        data,
        field_id=request.resolver_match.kwargs.get("field_id"),
    )
    return dto.draft(draft, detail=True), 200


def parse_import_upload(request):
    try:
        length = int(request.META.get("CONTENT_LENGTH", "0"))
    except ValueError:
        raise AccessError("validation_error") from None
    if length > MAX_FILE_BYTES + 65536:
        raise AccessError("validation_error", 413)
    if set(request.POST) != {"expected_revision", "mode"} or set(request.FILES) != {"file"}:
        raise AccessError("validation_error")
    if any(len(v) != 1 for _, v in request.POST.lists()) or len(request.FILES.getlist("file")) != 1:
        raise AccessError("validation_error")
    upload = request.FILES["file"]
    if upload.size > MAX_FILE_BYTES:
        raise AccessError("validation_error", 413)
    try:
        revision = int(request.POST["expected_revision"])
    except ValueError:
        raise AccessError("validation_error") from None
    if revision < 0 or request.POST["mode"] != "replace":
        raise AccessError("validation_error")
    suffix = upload.name.rsplit(".", 1)[-1].lower()
    if suffix not in {"csv", "xlsx"}:
        raise AccessError("validation_error")
    return {
        "expected_revision": revision,
        "mode": "replace",
        "_content": upload.read(MAX_FILE_BYTES + 1),
        "_format": suffix,
    }


def create_import(request, data, master_id):
    content, file_format = data.pop("_content", None), data.pop("_format", None)
    value = import_services.create_preview(
        operation_context(request),
        master_id,
        route(request, "draft_id"),
        data,
        content=content,
        file_format=file_format,
    )
    return dto.preview(value), 201


def change_import_row(request, data, master_id):
    value, row = import_services.change_import_row(
        operation_context(request),
        master_id,
        route(request, "draft_id"),
        route(request, "import_id"),
        route(request, "row_id"),
        data,
        retire=request.method == "DELETE",
    )
    return dto.preview(value), 200


def validate_import(request, data, master_id):
    value = import_services.validate_preview(
        operation_context(request),
        master_id,
        route(request, "draft_id"),
        route(request, "import_id"),
        data,
    )
    return dto.preview(value), 200


def confirm_import(request, data, master_id):
    value, draft = import_services.confirm_preview(
        operation_context(request),
        master_id,
        route(request, "draft_id"),
        route(request, "import_id"),
        data,
    )
    return {"import": dto.preview(value), "draft": dto.draft(draft, detail=True)}, 200


def validate_draft(request, data, master_id):
    from .authorization import can_publish

    draft, diagnostics = draft_services.validate_draft(
        operation_context(request), master_id, route(request, "draft_id"), data
    )
    return {
        "draft": dto.draft(draft),
        "diagnostics": diagnostics,
        "can_publish": can_publish(operation_context(request), master_id, draft.pk),
    }, 200


def publish(request, data, master_id):
    return dto.version(
        publish_draft(operation_context(request), master_id, route(request, "draft_id"), data),
        detail=True,
    ), 200
