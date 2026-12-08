"""Finite HTTP adapters for deferred master operations."""

from django.http import HttpResponse

from access.errors import AccessError
from access.http_helpers import operation_context
from access.validation import identifier

from . import services

MAX_UPLOAD = 16 * 1024 * 1024


def parse_upload(request):
    try:
        length = int(request.META.get("CONTENT_LENGTH", "0"))
    except ValueError:
        raise AccessError("validation_error") from None
    if length > MAX_UPLOAD + 65536:
        raise AccessError("validation_error", 413)
    required = {"request_id", "kind", "draft_id", "expected_revision"}
    if set(request.POST) != required or set(request.FILES) != {"file"}:
        raise AccessError("validation_error")
    if any(len(v) != 1 for _, v in request.POST.lists()) or len(request.FILES.getlist("file")) != 1:
        raise AccessError("validation_error")
    upload = request.FILES["file"]
    suffix = upload.name.rsplit(".", 1)[-1].lower()
    if (
        upload.size > MAX_UPLOAD
        or suffix not in {"csv", "xlsx"}
        or request.POST["kind"] != "import"
    ):
        raise AccessError("validation_error")
    try:
        revision = int(request.POST["expected_revision"])
    except ValueError:
        raise AccessError("validation_error") from None
    if revision < 0:
        raise AccessError("validation_error")
    return {
        "request_id": str(identifier(request.POST["request_id"])),
        "kind": "import",
        "draft_id": str(identifier(request.POST["draft_id"])),
        "expected_revision": revision,
        "_content": upload.read(MAX_UPLOAD + 1),
        "_format": suffix,
    }


def no_query(request):
    if request.GET:
        raise AccessError("validation_error")


def create(request, data, master_id):
    no_query(request)
    payload = dict(data)
    content, file_format = payload.pop("_content", None), payload.pop("_format", None)
    job = services.enqueue(
        operation_context(request), master_id, payload, content=content, file_format=file_format
    )
    return {"job": services.dto(job)}, 202


def detail(request, data, job_id):
    no_query(request)
    return {"job": services.dto(services.owned(operation_context(request), job_id))}, 200


def cancel(request, data, job_id):
    no_query(request)
    return {"job": services.dto(services.cancel(operation_context(request), job_id))}, 200


def download(request, data, job_id):
    no_query(request)
    content, file_format = services.download(operation_context(request), job_id)
    response = HttpResponse(
        content,
        content_type="text/csv; charset=utf-8"
        if file_format == "csv"
        else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    response["Content-Disposition"] = f'attachment; filename="export.{file_format}"'
    response["Cache-Control"] = "private, no-store"
    response["X-Content-Type-Options"] = "nosniff"
    return response, 200


def readiness(request, data, resource_id):
    from .health import readiness_status

    ready = readiness_status()
    return {"status": "ready" if ready else "not_ready"}, 200 if ready else 503


def listing(request, data, resource_id):
    from urllib.parse import urlencode

    from access.validation import page_number

    from .queries import listing as own_jobs

    allowed = {"page", "kind", "status"}
    if set(request.GET) - allowed or any(len(request.GET.getlist(k)) != 1 for k in request.GET):
        raise AccessError("validation_error")
    number = page_number(request.GET.get("page", "1"))
    kind = request.GET.get("kind")
    status = request.GET.get("status")
    if (
        number > 2147483647
        or kind is not None
        and kind not in ("import", "validate", "export")
        or status is not None
        and status not in ("queued", "running", "succeeded", "failed", "cancelled")
    ):
        raise AccessError("validation_error")
    count, items = own_jobs(operation_context(request), number, kind, status)

    def link(n):
        return request.path + "?" + urlencode({**request.GET.dict(), "page": n})

    return {
        "count": count,
        "next": link(number + 1) if number * 20 < count else None,
        "previous": link(number - 1) if number > 1 else None,
        "results": items,
    }, 200


def diagnostics_report(request, data, master_id):
    no_query(request)
    ids = request.resolver_match.kwargs
    payload = {
        "request_id": data["request_id"],
        "kind": "export",
        "format": "xlsx",
        "purpose": "diagnostics",
        "context": {
            "kind": "import",
            "draft_id": str(ids["draft_id"]),
            "import_id": str(ids["import_id"]),
            "expected_revision": data["expected_revision"],
            "expected_draft_revision": data["expected_draft_revision"],
        },
    }
    return {
        "job": services.dto(services.enqueue(operation_context(request), master_id, payload))
    }, 202
