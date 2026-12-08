"""Private photo reads and scalar metadata without loading blobs into user lists."""

from django.db.models import DateTimeField, OuterRef, Subquery

from .context import resolve_actor
from .errors import AccessError
from .models import ProfilePhoto, User
from .validation import identifier


def with_photo_metadata(queryset):
    timestamp = ProfilePhoto.objects.filter(user_id=OuterRef("pk")).values("updated_at")[:1]
    return queryset.annotate(photo_updated_at=Subquery(timestamp, output_field=DateTimeField()))


def own_profile(context):
    actor = resolve_actor(context)
    return with_photo_metadata(User.objects.filter(pk=actor.pk)).get()


def authorized_photo(context, user_id):
    actor = resolve_actor(context)
    target = User.objects.filter(pk=identifier(user_id)).only("id", "scope_id").first()
    if target is None:
        raise AccessError("not_found", 404)
    if actor.pk != target.pk:
        from .configuration_policy import require_target

        require_target(actor, target, "accounts.read")
    photo = ProfilePhoto.objects.filter(user=target).first()
    if photo is None:
        raise AccessError("not_found", 404)
    return bytes(photo.content)
