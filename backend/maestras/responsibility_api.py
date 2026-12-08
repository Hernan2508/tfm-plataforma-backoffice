"""Scoped plural designations and delegate-only identity candidates."""

from urllib.parse import urlencode

from access.authorization import has
from access.errors import AccessError
from access.http_helpers import operation_context
from access.queries import (
    responsibility_emails,
    responsibility_people,
    roles_in_area,
    user_identities,
)
from access.validation import page_number

from .authorization import master_access
from .read_api import filters
from .representations import identity
from .responsibility_services import update_responsibilities


def state(actor, master):
    rows = list(
        master.responsibility_designations.filter(ended_at__isnull=True).order_by(
            "assigned_at", "pk"
        )
    )
    ids = {
        pk for row in rows for pk in (row.responsible_id, row.assigned_by_id, row.ended_by_id) if pk
    }
    identities = user_identities(ids)
    emails = responsibility_emails(master.scope_id, [row.responsible_id for row in rows])
    roles = roles_in_area(master.scope_id, [row.responsible_id for row in rows])
    return {
        "master_id": str(master.pk),
        "revision": master.revision,
        "assignments": [
            {
                "id": str(row.pk),
                "responsible": identity(row.responsible_id, identities),
                "responsible_email": emails.get(row.responsible_id),
                "role": roles.get(row.responsible_id),
                "assigned_at": row.assigned_at.isoformat() if row.assigned_at else None,
                "assigned_by": identity(row.assigned_by_id, identities),
                "ended_at": row.ended_at.isoformat() if row.ended_at else None,
                "ended_by": identity(row.ended_by_id, identities),
            }
            for row in rows
        ],
        "available_actions": ["update"]
        if has(actor, "masters.delegate", master.scope_id, master.pk)
        else [],
    }


def listing(request, data, master_id):
    filters(request, ())
    actor, master = master_access(operation_context(request), master_id)
    return state(actor, master), 200


def update(request, data, master_id):
    context = operation_context(request)
    master = update_responsibilities(context, master_id, data)
    actor, master = master_access(context, master.pk)
    return state(actor, master), 200


def candidates(request, data, master_id):
    _, master = master_access(operation_context(request), master_id, "masters.delegate")
    values = filters(request, ("q", "page", "page_size"))
    query = values.get("q", "").strip()
    try:
        number, size = page_number(values.get("page", "1")), int(values.get("page_size", "50"))
    except ValueError:
        raise AccessError("validation_error") from None
    if len(query) > 150 or number < 1 or not 1 <= size <= 100:
        raise AccessError("validation_error")
    current = master.responsibility_designations.filter(ended_at__isnull=True).values(
        "responsible_id"
    )
    records = responsibility_people(master.scope_id, search=query).exclude(id__in=current)
    count = records.count()
    entries = list(records[(number - 1) * size : number * size])
    roles = roles_in_area(master.scope_id, [value["id"] for value in entries])

    def link(page):
        return request.path + "?" + urlencode({"q": query, "page": page, "page_size": size})

    return {
        "count": count,
        "next": link(number + 1) if number * size < count else None,
        "previous": link(number - 1) if number > 1 else None,
        "results": [
            {
                "id": str(value["id"]),
                "display_name": value["display_name"],
                "role": roles.get(value["id"]),
            }
            for value in entries
        ],
    }, 200
