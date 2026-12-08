"""Recoverable refresh cursors backed by committed per-owner inbox revisions."""

from django.core import signing

from access.context import resolve_actor
from access.errors import AccessError

from .models import InboxState

SALT = "tfm.notifications.owner-cursor.v1"


def change_snapshot(context, cursor=None):
    actor = resolve_actor(context)
    revision = (
        InboxState.objects.filter(owner=actor).values_list("revision", flat=True).first() or 0
    )
    reset, previous = cursor is None, revision
    if cursor is not None:
        if not isinstance(cursor, str) or len(cursor) > 1024:
            raise AccessError("validation_error")
        try:
            value = signing.loads(cursor, salt=SALT, max_age=900)
        except signing.SignatureExpired:
            reset = True
        except (signing.BadSignature, ValueError, UnicodeError, TypeError):
            raise AccessError("validation_error") from None
        else:
            if (
                not isinstance(value, dict)
                or value.get("owner") != str(actor.pk)
                or type(value.get("revision")) is not int
            ):
                raise AccessError("validation_error")
            previous = value["revision"]
            reset = value.get("epoch") != actor.session_epoch or not 0 <= previous <= revision
    signed = signing.dumps(
        {"owner": str(actor.pk), "epoch": actor.session_epoch, "revision": revision},
        salt=SALT,
        compress=True,
    )
    return {"cursor": signed, "changed": not reset and previous != revision, "reset": reset}
