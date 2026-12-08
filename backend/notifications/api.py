"""HTTP adaptation for the private notification inbox; no polling or push transport."""

from urllib.parse import urlencode

from access.errors import AccessError
from access.http_helpers import operation_context
from access.validation import page_number

from .queries import inbox_snapshot, master_contexts
from .representations import NotificationSerializer
from .services import mark_all_read, mark_read


def list_notifications(request, data, resource_id):
    if set(request.GET) - {"page", "read_status"} or any(
        len(request.GET.getlist(name)) > 1 for name in ("page", "read_status")
    ):
        raise AccessError("validation_error")
    try:
        number = page_number(request.GET.get("page", "1"))
        if number < 1:
            raise ValueError
    except ValueError:
        raise AccessError("validation_error")
    read_status = request.GET.get("read_status", "all")
    count, notices, unread = inbox_snapshot(
        operation_context(request), number, read_status=read_status
    )

    def url(page):
        return request.path + "?" + urlencode({"page": page, "read_status": read_status})

    return {
        "count": count,
        "next": url(number + 1) if number * 20 < count else None,
        "previous": url(number - 1) if number > 1 else None,
        "results": NotificationSerializer(
            notices,
            many=True,
            context={"master_contexts": master_contexts(operation_context(request), notices)},
        ).data,
        "unread_count": unread,
    }, 200


def mark_notification_read(request, data, resource_id):
    notice, unread = mark_read(operation_context(request), resource_id)
    return {
        "notification": NotificationSerializer(
            notice,
            context={"master_contexts": master_contexts(operation_context(request), [notice])},
        ).data,
        "unread_count": unread,
    }, 200


def mark_all_notifications_read(request, data, resource_id):
    return mark_all_read(operation_context(request)), 200


def strict_query(request, allowed):
    if set(request.GET) - set(allowed) or any(
        len(request.GET.getlist(key)) != 1 for key in request.GET
    ):
        raise AccessError("validation_error")


def changes(request, data, resource_id):
    from .changes import change_snapshot

    strict_query(request, {"cursor"})
    return change_snapshot(operation_context(request), request.GET.get("cursor")), 200


def events(request, data, resource_id):
    from django.http import StreamingHttpResponse

    from .streams import InboxStream

    strict_query(request, {"cursor"})
    header = request.headers.get("Last-Event-ID")
    if header is not None and "cursor" in request.GET:
        raise AccessError("validation_error")
    cursor = header if header is not None else request.GET.get("cursor")
    stream = InboxStream(operation_context(request), request.access_session.key, cursor)
    response = StreamingHttpResponse(stream, content_type="text/event-stream")
    response["Cache-Control"] = "no-store"
    response["X-Accel-Buffering"] = "no"
    return response, 200


def preferences(request, data, resource_id):
    from .preferences import get_preferences, update_preferences

    strict_query(request, set())
    context = operation_context(request)
    return (
        get_preferences(context) if request.method == "GET" else update_preferences(context, data)
    ), 200


def groups(request, data, resource_id):
    from .groups import group_snapshot

    strict_query(request, {"page", "read_status"})
    try:
        page = page_number(request.GET.get("page", "1"))
    except ValueError:
        raise AccessError("validation_error") from None
    status = request.GET.get("read_status", "all")
    if page < 1 or status not in {"all", "unread"}:
        raise AccessError("validation_error")
    count, unread, results = group_snapshot(operation_context(request), page, status)

    def url(number):
        return request.path + "?" + urlencode({"page": number, "read_status": status})

    return {
        "count": count,
        "next": url(page + 1) if page * 20 < count else None,
        "previous": url(page - 1) if page > 1 else None,
        "unread_count": unread,
        "results": results,
    }, 200
