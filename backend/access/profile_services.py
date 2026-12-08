"""Own-profile mutations with explicit names, stored identity and private photos."""

from django.db import transaction

from notifications.services import publish_profile_notice

from . import clock
from .audit import audited_operation, event
from .context import resolve_actor
from .models import ProfilePhoto
from .profile_photos import normalize_photo
from .validation import profile_changes


@audited_operation("updateProfile")
def update_profile(context, changes):
    values = profile_changes(changes)
    with transaction.atomic():
        user = resolve_actor(context, for_update=True)
        for field, value in values.items():
            setattr(user, field, value)
        user.save(update_fields=[*values, "updated_at"])
        audit = event(context.audit(user), "profile.update", user)
        publish_profile_notice(context, event_id=audit.pk, kind="profile.updated")
    return user


@audited_operation("uploadProfilePhoto")
def replace_photo(context, content):
    resolve_actor(context)
    normalized = normalize_photo(content)
    with transaction.atomic():
        user = resolve_actor(context, for_update=True)
        ProfilePhoto.objects.update_or_create(
            user=user, defaults={"content": normalized, "updated_at": clock.now()}
        )
        audit = event(context.audit(user), "profile.photo.update", user)
        publish_profile_notice(context, event_id=audit.pk, kind="profile.photo.updated")
    return user


@audited_operation("deleteProfilePhoto")
def delete_photo(context):
    with transaction.atomic():
        user = resolve_actor(context, for_update=True)
        deleted, _ = ProfilePhoto.objects.filter(user=user).delete()
        if deleted:
            audit = event(context.audit(user), "profile.photo.delete", user)
            publish_profile_notice(context, event_id=audit.pk, kind="profile.photo.removed")
