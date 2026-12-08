"""HTTP adapters for read-only conflict and staging diagnostic projections."""

from urllib.parse import urlencode

from access.errors import AccessError
from access.http_helpers import operation_context
from access.validation import page_number

from .conflict_queries import preview
from .import_diagnostics import page
from .read_api import filters, route


def conflicts(request, data, master_id):
    filters(request, ())
    return preview(operation_context(request), master_id, data), 200


def diagnostics(request, data, master_id):
    values = filters(request, ("expected_revision", "expected_draft_revision", "page", "severity"))
    try:
        raw = [values["expected_revision"], values["expected_draft_revision"]]
        if any(len(v) > 17 for v in raw):
            raise ValueError
        revision, draft_revision = map(int, raw)
        if min(revision, draft_revision) < 0:
            raise ValueError
    except (KeyError, ValueError):
        raise AccessError("validation_error") from None
    number = page_number(values.get("page", "1"))
    severity = values.get("severity", "all")
    if number > 2147483647 or severity not in ("all", "error", "warning"):
        raise AccessError("validation_error")
    result = page(
        operation_context(request),
        master_id,
        route(request, "draft_id"),
        route(request, "import_id"),
        revision,
        draft_revision,
        number,
        severity,
    )

    def link(n):
        return request.path + "?" + urlencode({**values, "page": n})

    return {
        **result,
        "next": link(number + 1) if number * 50 < result["count"] else None,
        "previous": link(number - 1) if number > 1 else None,
    }, 200
