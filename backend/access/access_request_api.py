"""Contract119 HTTP adapters; public receipts contain no identifiers or account state."""

from datetime import timedelta
from urllib.parse import urlencode

from django.db import transaction

from . import access_request_services as services
from . import clock
from .access_request_limits import public_limits
from .access_request_queries import (
    authorized_area_ids,
    configured_areas,
    detail,
    summary,
    visible_requests,
)
from .access_request_rules import ACCEPTED, email_input, submission_input, text
from .authorization import lock_scopes
from .context import resolve_actor
from .errors import AccessError
from .http_helpers import operation_context
from .validation import identifier, page_number


def query(request, allowed=()):
    if set(request.GET) - set(allowed) or any(
        len(request.GET.getlist(key)) != 1 for key in request.GET
    ):
        raise AccessError("validation_error", 400)


def public_options(request, data, resource_id):
    query(request)
    areas = [{"code": area.code, "name": area.name} for area in configured_areas()]
    if not areas:
        raise AccessError("service_unavailable", 503)
    return {"areas": areas}, 200


def submit(request, data, resource_id):
    query(request)
    submission_id, private = submission_input(data)
    allowed = public_limits(request, email=private["email"])
    services.submit(submission_id, private, request.correlation_id, email_allowed=allowed)
    return ACCEPTED, 202


def resend(request, data, resource_id):
    query(request)
    email = email_input(data["email"])
    allowed = public_limits(request, email=email)
    services.resend(email, request.correlation_id, email_allowed=allowed)
    return ACCEPTED, 202


def confirm(request, data, resource_id):
    query(request)
    public_limits(request, confirm=True)
    services.confirm(text(data["token"], 512))
    return None, 204


@transaction.atomic
def admin_options(request, data, resource_id):
    query(request)
    lock_scopes([])
    actor = resolve_actor(operation_context(request), for_update=True)
    return {"can_review_access_requests": authorized_area_ids(actor).exists()}, 200


@transaction.atomic
def listing(request, data, resource_id):
    query(request, ("page", "status", "age", "order"))
    number = page_number(request.GET.get("page", "1"))
    status = request.GET.get("status", "pending_review")
    if status not in ("pending_review", "approved", "rejected", "all"):
        raise AccessError("validation_error", 400)
    age = request.GET.get("age", "all")
    order = request.GET.get("order", "newest")
    if age not in ("all", "7", "30") or order not in ("oldest", "newest"):
        raise AccessError("validation_error", 400)
    lock_scopes([])
    actor = resolve_actor(operation_context(request), for_update=True)
    if not authorized_area_ids(actor).exists():
        raise AccessError("permission_denied", 403)
    queryset = visible_requests(actor)
    if status != "all":
        queryset = queryset.filter(status=status)
    if age != "all":
        queryset = queryset.filter(created_at__lte=clock.now() - timedelta(days=int(age)))
    count = queryset.count()
    offset = (number - 1) * 20
    ordering = ("created_at", "id") if order == "oldest" else ("-created_at", "-id")
    entries = list(queryset.order_by(*ordering)[offset : offset + 20])

    def url(page):
        filters = {"page": page, "status": status}
        if "age" in request.GET:
            filters["age"] = age
        if "order" in request.GET:
            filters["order"] = order
        return request.path + "?" + urlencode(filters)

    return {
        "count": count,
        "next": url(number + 1) if number * 20 < count else None,
        "previous": url(number - 1) if number > 1 else None,
        "results": [summary(item) for item in entries],
    }, 200


@transaction.atomic
def get_detail(request, data, resource_id):
    query(request)
    lock_scopes([])
    actor = resolve_actor(operation_context(request), for_update=True)
    item = visible_requests(actor).filter(pk=identifier(resource_id)).first()
    if item is None:
        raise AccessError("not_found", 404)
    return detail(item, actor), 200


def approve(request, data, resource_id):
    query(request)
    return services.decide(operation_context(request), resource_id, data, approve=True), 200


def reject(request, data, resource_id):
    query(request)
    return services.decide(operation_context(request), resource_id, data, approve=False), 200


PUBLIC_HANDLERS = {
    "getPublicAccessRequestOptions": public_options,
    "submitAccessRequest": submit,
    "resendAccessRequestVerification": resend,
    "confirmAccessRequestEmail": confirm,
}
ADMIN_HANDLERS = {
    "getAdministrativeAccessRequestOptions": admin_options,
    "listAdministrativeAccessRequests": listing,
    "getAdministrativeAccessRequest": get_detail,
    "approveAccessRequest": approve,
    "rejectAccessRequest": reject,
}
