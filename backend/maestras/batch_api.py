"""Small HTTP adapters for one atomic changed-row commit."""

from access.http_helpers import operation_context

from .batch_services import batch_draft, batch_import
from .read_api import route


def draft(request, data, master_id):
    return batch_draft(operation_context(request), master_id, route(request, "draft_id"), data), 200


def staging(request, data, master_id):
    return batch_import(
        operation_context(request),
        master_id,
        route(request, "draft_id"),
        route(request, "import_id"),
        data,
    ), 200
