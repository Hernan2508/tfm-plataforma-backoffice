"""Read-only liveness checks for bounded streams; never slides session activity."""

from django.contrib.sessions.models import Session

from . import clock
from .models import LoginSession
from .session_limits import session_deadlines


def stream_session_current(key, owner_id, epoch):
    registry = LoginSession.objects.select_related("user").filter(key=key, user_id=owner_id).first()
    moment = clock.now()
    if (
        registry is None
        or registry.revoked_at
        or registry.user.status != "active"
        or registry.epoch != epoch
        or registry.user.session_epoch != epoch
    ):
        return False
    idle, absolute = session_deadlines(registry)
    if moment >= idle or moment >= absolute:
        return False
    persisted = Session.objects.filter(session_key=key, expire_date__gt=moment).first()
    return persisted is not None and persisted.get_decoded().get("_auth_user_id") == str(owner_id)
