"""Narrow accountless-notice interface; no private payload leaves Access."""

from .access_request_queries import review_recipients, visible_requests
from .models import AccessRequest


def verified_event_exists(request_id, event_id):
    return AccessRequest.objects.filter(
        pk=request_id, notice_event_id=event_id, verified_at__isnull=False
    ).exists()


def notice_recipients(request_id):
    return review_recipients(request_id)


def visible_notice_request_ids(actor):
    return visible_requests(actor).values("pk")
