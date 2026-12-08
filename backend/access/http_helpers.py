"""HTTP list helpers shared by the read handlers."""

import uuid
from urllib.parse import urlencode

from .context import OperationContext, audit_context
from .errors import AccessError
from .validation import page_number


def operation_context(request):
    if not hasattr(request, "operation_id"):
        request.operation_id = uuid.uuid4()
    return OperationContext(
        request.user.pk, request.access_session.epoch, request.correlation_id, request.operation_id
    )


def request_audit_context(request):
    if not hasattr(request, "operation_id"):
        request.operation_id = uuid.uuid4()
    return audit_context(request.user, request.correlation_id, request.operation_id)


def archived_filter(request):
    value = request.GET.get("archived", "exclude")
    if value not in ("exclude", "only", "all") or len(request.GET.getlist("archived")) > 1:
        raise AccessError("validation_error")
    return value


def page(request, qs, serializer, *, ordering=("pk",), serializer_context=None):
    if any(len(request.GET.getlist(key)) > 1 for key in ("page", "page_size")):
        raise AccessError("validation_error")
    try:
        number = page_number(request.GET.get("page", "1"))
        size = int(request.GET.get("page_size", 25))
        if number < 1 or not 1 <= size <= 100:
            raise ValueError
    except ValueError:
        raise AccessError("validation_error")
    count = qs.count()

    def url(n):
        query = request.GET.copy()
        query["page"] = n
        return request.path + "?" + urlencode(query)

    return {
        "count": count,
        "next": url(number + 1) if number * size < count else None,
        "previous": url(number - 1) if number > 1 else None,
        "results": serializer(
            qs.order_by(*ordering)[(number - 1) * size : number * size],
            many=True,
            **({"context": serializer_context} if serializer_context is not None else {}),
        ).data,
    }


def query_filters(request, names):
    filters = {}
    for name in names:
        value = request.GET.get(name, "").strip()
        if not value:
            continue
        if name.endswith("_id"):
            try:
                uuid.UUID(value)
            except ValueError:
                raise AccessError("validation_error")
        if name == "status" and value not in ("pending", "active", "inactive"):
            raise AccessError("validation_error")
        filters[name] = value
    return filters


def activity_filters(request):
    filters = query_filters(request, ["scope_id", "user_id"])
    for name in ("search", "action", "outcome", "since", "until"):
        value = request.GET.get(name, "").strip()
        if value:
            filters[name] = value
    return filters
