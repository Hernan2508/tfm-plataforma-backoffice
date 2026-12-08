"""Bounded serialized comparison pages; no persisted comparison or mutation."""

from urllib.parse import urlencode

from django.http import JsonResponse

from access.errors import AccessError
from access.http_helpers import operation_context

from .comparison_queries import MAX_RESPONSE_BYTES, compare, request_options
from .read_api import filters


def comparison(request, data, master_id):
    params = filters(
        request,
        (
            "before_type",
            "before_id",
            "before_revision",
            "after_type",
            "after_id",
            "after_revision",
            "change",
            "page",
            "page_size",
        ),
    )
    options = request_options(params)
    result = compare(operation_context(request), master_id, options)
    number, size = options["page"], options["page_size"]

    def link(page):
        return request.path + "?" + urlencode({**params, "page": page, "page_size": size})

    result["next"] = link(number + 1) if number * size < result["count"] else None
    result["previous"] = link(number - 1) if number > 1 else None
    response = JsonResponse(
        result, json_dumps_params={"ensure_ascii": False, "separators": (",", ":")}
    )
    if len(response.content) > MAX_RESPONSE_BYTES:
        raise AccessError(
            "validation_error",
            413,
            "Reduce el tamaño de página; la respuesta de comparación supera 2 MiB.",
        )
    return response, 200
