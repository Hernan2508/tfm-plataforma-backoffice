"""Activity HTTP filters and pagination; queries own authorization and aggregation."""

from .activity_queries import activity_summary, filtered_activity
from .http_helpers import activity_filters, operation_context, page
from .representations import AuditSerializer


def list_activity(request, data, resource_id):
    events, _, _ = filtered_activity(operation_context(request), **activity_filters(request))
    return page(request, events, AuditSerializer, ordering=("-occurred_at", "id")), 200


def summarize_activity(request, data, resource_id):
    return activity_summary(operation_context(request), **activity_filters(request)), 200
