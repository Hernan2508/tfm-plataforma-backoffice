"""Public transactional notice publication and owned read-state mutations."""

from django.db import transaction

from access import clock
from access.authorization import has
from access.context import resolve_actor
from access.errors import AccessError
from access.validation import identifier

from .models import Notification
from .outbox import bind_event, enqueue_refresh
from .queries import visible_for_actor

__all__ = [
    "publish_profile_notice",
    "publish_master_notice",
    "publish_invitation_notice",
    "publish_access_request_notice",
    "mark_read",
    "mark_all_read",
]

PROFILE_NOTICES = {
    "profile.updated": ("Perfil actualizado", "Los datos de tu perfil se guardaron correctamente."),
    "profile.photo.updated": ("Foto actualizada", "Tu foto de perfil se guardó correctamente."),
    "profile.photo.removed": ("Foto retirada", "Tu foto de perfil se retiró correctamente."),
}


def publish_profile_notice(context, *, event_id, kind):
    """Called inside the business/audit transaction; one notice for that event."""
    if not transaction.get_connection().in_atomic_block:
        raise RuntimeError("Notice publication requires the business transaction")
    if kind not in PROFILE_NOTICES:
        raise AccessError("validation_error")
    actor = resolve_actor(context, for_update=True)
    owner_id, event_id = actor.pk, identifier(event_id)
    title, message = PROFILE_NOTICES[kind]
    bind_event(owner_id, event_id, kind, {"target_url": "/profile"})
    notice, _ = Notification.objects.get_or_create(
        event_id=event_id,
        owner_id=owner_id,
        defaults={
            "owner_id": owner_id,
            "kind": kind,
            "title": title,
            "message": message,
            "target_url": "/profile",
        },
    )
    if notice.owner_id != owner_id or notice.kind != kind:
        raise RuntimeError("Notice event identity mismatch")
    return notice


def mark_read(context, notification_id):
    notification_id = identifier(notification_id)
    with transaction.atomic():
        # Same owner lock used by profile writes and read-all; never lock a notice first.
        actor = resolve_actor(context, for_update=True)
        notice = visible_for_actor(actor).filter(pk=notification_id).first()
        if notice is None:
            raise AccessError("not_found", 404)
        if notice.read_at is None:
            notice.read_at = clock.now()
            notice.save(update_fields=["read_at"])
            enqueue_refresh(actor.pk)
        unread = visible_for_actor(actor).filter(read_at__isnull=True).count()
        return notice, unread


def mark_all_read(context):
    with transaction.atomic():
        actor = resolve_actor(context, for_update=True)
        updated = visible_for_actor(actor).filter(read_at__isnull=True).update(read_at=clock.now())
        if updated:
            enqueue_refresh(actor.pk)
        unread = visible_for_actor(actor).filter(read_at__isnull=True).count()
        return {"updated_count": updated, "unread_count": unread}


def publish_master_notice(context, *, event_id, resource_id, scope_id, version_id):
    """Publishing verifies a current designation; the notice still targets only its actor."""
    if not transaction.get_connection().in_atomic_block:
        raise RuntimeError("Notice publication requires the business transaction")
    actor = resolve_actor(context, for_update=True)
    resource_id, version_id = identifier(resource_id), identifier(version_id)
    if not has(actor, "masters.read", identifier(scope_id), resource_id):
        return None
    target = f"/masters/{resource_id}/versions/{version_id}"
    bind_event(
        actor.pk,
        identifier(event_id),
        "master.published",
        {"resource_id": str(resource_id), "version_id": str(version_id), "target_url": target},
    )
    notice, _ = Notification.objects.get_or_create(
        event_id=identifier(event_id),
        owner_id=actor.pk,
        defaults={
            "owner_id": actor.pk,
            "kind": "master.published",
            "title": "Versión publicada",
            "message": "La versión de la maestra se publicó correctamente.",
            "target_url": target,
            "resource_id": resource_id,
        },
    )
    if (
        notice.owner_id != actor.pk
        or notice.resource_id != resource_id
        or notice.target_url != target
    ):
        raise RuntimeError("Notice event identity mismatch")
    return notice


def publish_invitation_notice(context, *, event_id):
    """Record the inviting actor's request; SMTP acceptance is a separate outcome."""
    if not transaction.get_connection().in_atomic_block:
        raise RuntimeError("Notice publication requires the business transaction")
    actor = resolve_actor(context, for_update=True)
    bind_event(actor.pk, identifier(event_id), "invitation.requested", {"target_url": "/users"})
    notice, _ = Notification.objects.get_or_create(
        event_id=identifier(event_id),
        owner_id=actor.pk,
        defaults={
            "owner_id": actor.pk,
            "kind": "invitation.requested",
            "title": "Invitación solicitada",
            "message": "Se registró una solicitud de invitación. Consulta su estado en Usuarios.",
            "target_url": "/users",
        },
    )
    if (
        notice.owner_id != actor.pk
        or notice.kind != "invitation.requested"
        or notice.target_url != "/users"
        or notice.resource_id is not None
    ):
        raise RuntimeError("Notice event identity mismatch")
    return notice


def publish_access_request_notice(*, event_id, request_id, recipients):
    """System verification event; never attributed to an applicant or administrator."""
    return bind_event(
        None,
        event_id,
        "access_request.received",
        {
            "access_request_id": str(request_id),
            "recipient_ids": [str(pk) for pk in recipients],
            "target_url": "/users?tab=access-requests",
        },
    )
