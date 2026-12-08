"""HTTP adapters for owner-isolated, authorized workload snapshots."""

import re

from django.http import HttpResponse

from access.errors import AccessError
from access.http_helpers import operation_context

from . import batch_services
from .api import _page
from .export_files import download as export


def classification(request, data, id=None):
    _page(request, set())
    return batch_services.classification(operation_context(request), id), 200


def create(request, data, id=None):
    result = batch_services.create(operation_context(request), data)
    return result, 200 if result["reused"] else 201


def listing(request, data, id=None):
    return batch_services.listing(operation_context(request), _page(request, {"page"})), 200


def detail(request, data, id=None):
    _page(request, set())
    context = operation_context(request)
    return batch_services.describe(context, batch_services.record(context, id)), 200


def download(request, data, id=None):
    _page(request, {"group"})
    group = request.GET.get("group")
    if group is not None and re.fullmatch(r"[a-f0-9]{64}", group) is None:
        raise AccessError("validation_error")
    content, filename, mime = export(operation_context(request), id, group)
    response = HttpResponse(content, content_type=mime)
    response["Content-Disposition"] = f'attachment; filename="{filename}"'
    response["Cache-Control"] = "no-store"
    response["X-Content-Type-Options"] = "nosniff"
    return response, 200


HANDLERS = {
    "classifyPretemporalLoad": classification,
    "listWorkloadBatches": listing,
    "createWorkloadBatch": create,
    "getWorkloadBatch": detail,
    "downloadWorkloadBatch": download,
}
