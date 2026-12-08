"""Activity filters and aggregates computed over the permitted event queryset."""

import re
from datetime import timedelta
from zoneinfo import ZoneInfo

from django.db.models import Count, Q
from django.db.models.functions import TruncDate
from django.utils.dateparse import parse_datetime
from django.utils.timezone import is_aware

from . import clock
from .errors import AccessError
from .queries import list_access_events
from .validation import bounded_text, identifier

ACTIVITY_ZONE = ZoneInfo("America/Lima")


def activity_period(since=None, until=None, *, default=False):
    if since is None and until is None:
        if not default:
            return None, None
        until = clock.now()
        return until - timedelta(days=7), until
    if since is None or until is None:
        raise AccessError("validation_error", 400, "Indica inicio y fin del periodo.")
    values = []
    for value in (since, until):
        if (
            not isinstance(value, str)
            or len(value) > 40
            or not re.fullmatch(
                r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})", value
            )
        ):
            raise AccessError("validation_error", 400, "Usa fechas RFC3339 con zona.")
        try:
            parsed = parse_datetime(value)
        except ValueError:
            raise AccessError("validation_error")
        if parsed is None or not is_aware(parsed):
            raise AccessError("validation_error")
        values.append(parsed)
    since, until = values
    if since >= until or until - since > timedelta(days=31):
        raise AccessError(
            "validation_error", 400, "El periodo debe ser positivo y de hasta 31 días."
        )
    return since, until


def filtered_activity(
    context,
    *,
    scope_id=None,
    user_id=None,
    search="",
    action=None,
    outcome=None,
    since=None,
    until=None,
    default_period=False,
):
    queryset = list_access_events(context, scope_id=scope_id)
    user_id = identifier(user_id, optional=True)
    search = bounded_text(search, 150, required=False)
    start, end = activity_period(since, until, default=default_period)
    if user_id is not None:
        queryset = queryset.filter(Q(actor_id=user_id) | Q(account_id=user_id))
    if search:
        queryset = queryset.filter(
            Q(actor_display_name__icontains=search) | Q(account_display_name__icontains=search)
        )
    for field, value, limit in (("action", action, 80), ("outcome", outcome, 32)):
        if value is not None:
            queryset = queryset.filter(**{field: bounded_text(value, limit)})
    if start is not None:
        queryset = queryset.filter(occurred_at__gte=start, occurred_at__lt=end)
    return queryset, start, end


def activity_summary(context, **filters):
    queryset, start, end = filtered_activity(context, default_period=True, **filters)
    # Remove all ordering before aggregation: no page slice or hidden grouping keys.
    queryset = queryset.order_by()
    by_day = list(
        queryset.annotate(date=TruncDate("occurred_at", tzinfo=ACTIVITY_ZONE))
        .values("date")
        .annotate(count=Count("pk"))
        .order_by("date")
    )
    for row in by_day:
        row["date"] = row["date"].isoformat()
    actors = list(
        queryset.values("actor_id", "actor_display_name")
        .annotate(count=Count("pk"))
        .order_by("-count", "actor_id")[:11]
    )
    return {
        "total": queryset.count(),
        "period": {
            "since": start.isoformat(),
            "until": end.isoformat(),
            "time_zone": "America/Lima",
        },
        "by_day": by_day,
        "by_action": list(queryset.values("action").annotate(count=Count("pk")).order_by("action")),
        "by_outcome": list(
            queryset.values("outcome").annotate(count=Count("pk")).order_by("outcome")
        ),
        "by_actor": actors[:10],
        "actors_truncated": len(actors) > 10,
    }
