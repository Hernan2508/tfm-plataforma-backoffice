"""HTTP adaptation; all reads are restricted to the current uploader."""

from access.errors import AccessError
from access.http_helpers import operation_context

from . import services
from .parser import MAX_ARCHIVE, InvalidArchive


def parse_upload(request):
    if (
        request.content_type != "multipart/form-data"
        or set(request.POST)
        or set(request.FILES) != {"file"}
    ):
        raise AccessError("validation_error", 400, "Selecciona un único archivo ZIP.")
    uploads = request.FILES.getlist("file")
    if len(uploads) != 1 or uploads[0].size > MAX_ARCHIVE:
        raise AccessError("validation_error", 400, "Selecciona un ZIP de hasta 16 MiB.")
    upload = uploads[0]
    filename = upload.name
    if (
        not filename.lower().endswith(".zip")
        or len(filename) > 180
        or any(ord(c) < 32 for c in filename)
    ):
        raise AccessError(
            "validation_error", 400, "Usa un archivo .zip con un nombre de hasta 180 caracteres."
        )
    return {"filename": filename, "payload": upload.read(MAX_ARCHIVE + 1)}


def upload(request, data, id=None):
    try:
        return services.register(operation_context(request), **data), 200
    except InvalidArchive as exc:
        raise AccessError("validation_error", 400, str(exc)) from exc


def _page(request, allowed):
    if set(request.GET) - allowed or any(len(request.GET.getlist(key)) != 1 for key in request.GET):
        raise AccessError("validation_error")
    try:
        page = int(request.GET.get("page", "1"))
    except ValueError as exc:
        raise AccessError("validation_error") from exc
    if page < 1 or page > 2000:
        raise AccessError("validation_error")
    return page


def listing(request, data, id=None):
    return services.listing(operation_context(request), _page(request, {"page"})), 200


def rows(request, data, id=None):
    page = _page(request, {"page", "category", "ticket"})
    category = request.GET.get("category", "recepcionados")
    ticket = request.GET.get("ticket", "").strip()
    if category not in {"recepcionados", "pendientes", "otros"} or len(ticket) > 255:
        raise AccessError("validation_error")
    return services.rows(operation_context(request), id, category, ticket, page), 200
