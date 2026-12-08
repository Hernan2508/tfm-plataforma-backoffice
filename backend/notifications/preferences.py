"""Owner-only presentation preferences; security and transactional mail are immutable."""

from django.db import transaction

from access.context import resolve_actor
from access.errors import AccessError

from .models import NotificationPreference, default_preferences
from .outbox import enqueue_refresh

KIND_PREFERENCE = {
    "profile.updated": "profile_updates",
    "profile.photo.updated": "profile_updates",
    "profile.photo.removed": "profile_updates",
    "access_request.received": "invitations",
    "invitation.requested": "invitations",
    "master.published": "master_publications",
}


def values_for(owner_id):
    stored = NotificationPreference.objects.filter(owner_id=owner_id).first()
    return dict(stored.preferences) if stored else default_preferences()


def preference_dto(row=None):
    return {
        "revision": row.revision if row else 0,
        "preferences": dict(row.preferences) if row else default_preferences(),
        "security_in_app": True,
        "operational_email": False,
    }


def get_preferences(context):
    actor = resolve_actor(context)
    return preference_dto(NotificationPreference.objects.filter(owner=actor).first())


@transaction.atomic
def update_preferences(context, data):
    actor = resolve_actor(context, for_update=True)
    desired = data.get("preferences")
    expected = data.get("expected_revision")
    if (
        set(data) != {"preferences", "expected_revision"}
        or type(expected) is not int
        or expected < 0
    ):
        raise AccessError("validation_error")
    if (
        not isinstance(desired, dict)
        or set(desired) != set(default_preferences())
        or any(type(value) is not bool for value in desired.values())
    ):
        raise AccessError("validation_error")
    row, _ = NotificationPreference.objects.get_or_create(owner=actor)
    if row.revision != expected:
        raise AccessError("conflict", 409)
    if row.preferences != desired:
        row.preferences = dict(desired)
        row.revision += 1
        row.save(update_fields=["preferences", "revision"])
        enqueue_refresh(actor.pk)
    return preference_dto(row)
