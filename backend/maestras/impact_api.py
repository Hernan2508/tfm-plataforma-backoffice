"""HTTP adapter for paged registered structure impact."""

from urllib.parse import urlencode

from access.errors import AccessError
from access.http_helpers import operation_context
from access.validation import page_number

from .impact_queries import draft_impact
from .read_api import filters, route


def impact(request, data, master_id):
    values = filters(request, ("expected_revision", "page", "page_size"))
    try:
        revision = int(values["expected_revision"])
        page, size = page_number(values.get("page", "1")), int(values.get("page_size", "50"))
        if revision < 0:
            raise ValueError
    except (KeyError, ValueError):
        raise AccessError(
            "validation_error", 400, "Indica una revisión y paginación válidas."
        ) from None
    result = draft_impact(
        operation_context(request), master_id, route(request, "draft_id"), revision, page, size
    )

    def link(number):
        return request.path + "?" + urlencode({**values, "page": number, "page_size": size})

    result["next"] = link(page + 1) if page * size < result["count"] else None
    result["previous"] = link(page - 1) if page > 1 else None
    return result, 200
