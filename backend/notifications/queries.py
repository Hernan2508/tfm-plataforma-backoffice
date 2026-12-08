"""Read only the current authenticated user's persistent notices."""

from django.db import transaction
from django.db.models import Q

from access.context import resolve_actor
from access.errors import AccessError
from access.queries import readable_master_ids, visible_scopes
from maestras.public import publication_notice_contexts

from .models import Notification
from .preferences import KIND_PREFERENCE, values_for


def master_contexts(context, notices):
    references = {
        notice.event_id: (notice.resource_id, notice.target_url)
        for notice in notices
        if notice.kind == "master.published" and notice.resource_id is not None
    }
    return publication_notice_contexts(context, references) if references else {}


def visible_for_actor(actor):
    notices = Notification.objects.filter(owner_id=actor.pk).filter(
        Q(resource_id__isnull=True) | Q(resource_id__in=readable_master_ids(actor))
    )

    # Generic Users links require current scoped read authority, including its role/team policy.
    if not visible_scopes(actor, "accounts.read").exists():
        notices = notices.exclude(kind="invitation.requested")
    from access.access_request_notices import visible_notice_request_ids

    notices = notices.filter(
        Q(access_request__isnull=True) | Q(access_request_id__in=visible_notice_request_ids(actor))
    )
    preferences = values_for(actor.pk)
    muted = [kind for kind, preference in KIND_PREFERENCE.items() if not preferences[preference]]
    return notices.exclude(kind__in=muted)


def owned_notifications(context):
    actor = resolve_actor(context)
    return visible_for_actor(actor)


def inbox_snapshot(context, page, *, read_status="all"):
    if type(page) is not int or page < 1 or read_status not in ("all", "unread"):
        raise AccessError("validation_error")
    with transaction.atomic():
        actor = resolve_actor(context, for_update=True)
        owned = visible_for_actor(actor)
        queryset = owned.filter(read_at__isnull=True) if read_status == "unread" else owned
        return (
            queryset.count(),
            list(queryset.order_by("-created_at", "-id")[(page - 1) * 20 : page * 20]),
            owned.filter(read_at__isnull=True).count(),
        )
