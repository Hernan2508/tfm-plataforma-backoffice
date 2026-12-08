"""Bounded SQL groups after current inbox visibility; never rewrites notice history."""

from django.db import transaction
from django.db.models import Count, Max, OuterRef, Q, Subquery, TextField, Value
from django.db.models.functions import Cast, Coalesce

from access.context import resolve_actor
from maestras.public import publication_notice_period_expression

from .models import Notification
from .preferences import values_for
from .queries import master_contexts, visible_for_actor

TITLES = {
    "profile.updated": "Perfil actualizado",
    "profile.photo.updated": "Foto actualizada",
    "profile.photo.removed": "Foto retirada",
    "access_request.received": "Solicitud de acceso",
    "invitation.requested": "Invitación solicitada",
    "master.published": "Versión publicada",
}


@transaction.atomic
def group_snapshot(context, page, read_status):
    actor = resolve_actor(context, for_update=True)
    visible = visible_for_actor(actor)
    unread = visible.filter(read_at__isnull=True).count()
    selected = visible.filter(read_at__isnull=True) if read_status == "unread" else visible
    grouping = values_for(actor.pk)["grouping"]
    key = (
        Coalesce(Cast("resource_id", TextField()), Value(""), output_field=TextField())
        if grouping
        else Cast("id", TextField())
    )
    base = selected.annotate(
        group_resource=key,
        group_period=Coalesce(publication_notice_period_expression(), Value(""))
        if grouping
        else Value(""),
    )
    latest = base.filter(
        kind=OuterRef("kind"),
        group_resource=OuterRef("group_resource"),
        group_period=OuterRef("group_period"),
    ).order_by("-created_at", "-id")
    grouped = (
        base.order_by()
        .values("kind", "group_resource", "group_period")
        .annotate(
            count=Count("id"),
            unread_count=Count("id", filter=Q(read_at__isnull=True)),
            last_created_at=Max("created_at"),
            latest_id=Subquery(latest.values("id")[:1]),
        )
        .order_by("-last_created_at", "kind", "group_resource", "group_period")
    )
    count = grouped.count()
    offset = (page - 1) * 20
    entries = list(grouped[offset : offset + 20]) if offset < count else []
    notices = {
        n.pk: n for n in Notification.objects.filter(pk__in=[row["latest_id"] for row in entries])
    }
    contexts = master_contexts(context, notices.values())
    results = []
    for row in entries:
        notice = notices[row["latest_id"]]
        import hashlib

        group_id = hashlib.sha256(
            f"{actor.pk}|{row['kind']}|{row['group_resource']}|{row['group_period']}".encode()
        ).hexdigest()
        results.append(
            {
                "id": group_id,
                "kind": row["kind"],
                "title": TITLES[row["kind"]],
                "count": row["count"],
                "unread_count": row["unread_count"],
                "last_created_at": row["last_created_at"].isoformat(),
                "target_url": notice.target_url,
                "master_context": contexts.get(notice.event_id),
            }
        )
    return count, unread, results
