"""HTTP adapters for private session tools and scoped configuration projections."""

from urllib.parse import urlencode

from . import configuration_detail_queries as details
from . import own_security_services as own
from . import session_batch_services as batches
from .context import resolve_actor
from .errors import AccessError
from .http_helpers import operation_context
from .session_limits import session_deadlines
from .validation import page_number


def params(request, allowed=()):
    if set(request.GET) - set(allowed) or any(
        len(request.GET.getlist(key)) != 1 for key in request.GET
    ):
        raise AccessError("validation_error")
    return request.GET.dict()


def paged(request, queryset, projection, ordering):
    values = params(request, ("page", "page_size"))
    try:
        number, size = page_number(values.get("page", "1")), int(values.get("page_size", "25"))
        if number < 1 or not 1 <= size <= 50:
            raise ValueError
    except ValueError:
        raise AccessError("validation_error") from None
    count = queryset.count()
    result = {
        "count": count,
        "next": request.path + "?" + urlencode({"page": number + 1, "page_size": size})
        if number * size < count
        else None,
        "previous": request.path + "?" + urlencode({"page": number - 1, "page_size": size})
        if number > 1
        else None,
        "results": [
            projection(value)
            for value in queryset.order_by(*ordering)[(number - 1) * size : number * size]
        ],
    }
    resolve_actor(operation_context(request))
    return result, 200


def session_dto(value, current_id):
    return {
        "id": str(value.public_id),
        "alias": value.alias,
        "is_current": value.public_id == current_id,
        "started_at": value.started_at,
        "activity_at": value.activity_at,
        "expires_at": min(session_deadlines(value)),
        "revoked_at": value.revoked_at,
        "remember_me": value.remember_me,
        "browser_family": value.browser_family,
        "os_family": value.os_family,
        "device_type": value.device_type,
        "ip_address": value.ip_address,
        "approximate_location": None,
    }


def work_context(request, data, resource_id):
    params(request)
    return details.work_context(operation_context(request)), 200


def list_sessions(request, data, resource_id):
    return paged(
        request,
        own.sessions(operation_context(request), request.access_session.public_id),
        lambda value: session_dto(value, request.access_session.public_id),
        ("_current_order", "-started_at", "public_id"),
    )


def rename_session(request, data, resource_id):
    params(request)
    value = own.rename(operation_context(request), resource_id, data)
    return session_dto(value, request.access_session.public_id), 200


def revoke_selected(request, data, resource_id):
    params(request)
    result = own.revoke_selected(operation_context(request), request.access_session.public_id, data)
    if result["current_revoked"]:
        request.session.flush()
    return result, 200


def security_events(request, data, resource_id):
    return paged(
        request,
        own.security_events(operation_context(request)),
        lambda value: {
            "id": str(value.pk),
            "action": value.action,
            "outcome": value.outcome,
            "occurred_at": value.occurred_at,
        },
        ("-occurred_at", "id"),
    )


def comparison(request, data, resource_id):
    values = params(request, ("before_id", "after_id", "scope_id"))
    if set(values) != {"before_id", "after_id", "scope_id"}:
        raise AccessError("validation_error")
    return details.compare_access(operation_context(request), **values), 200


def preview_batch(request, data, resource_id):
    params(request)
    try:
        return batches.preview(operation_context(request), data), 200
    except AccessError as error:
        error.audit_recorded = True
        raise


def confirm_batch(request, data, resource_id):
    params(request)
    return batches.confirm(operation_context(request), data), 200
