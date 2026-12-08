"""Account session authentication, explicit activity and revocation lifecycle."""

from django.conf import settings
from django.contrib.auth import login, logout
from django.contrib.auth.hashers import check_password, make_password
from django.contrib.sessions.models import Session
from django.db import transaction
from django.db.models import F

from . import clock
from .audit import event
from .errors import AccessError
from .http_helpers import request_audit_context
from .models import LoginSession, User
from .rate_limits import login_attempt
from .session_limits import remember_expiry, session_deadlines
from .session_recognition import recognition

DUMMY_HASH = make_password("synthetic-dummy-account-timing")


def login_account(request, data):
    remember = data.get("remember_me", False)
    if type(remember) is not bool:
        raise AccessError("validation_error", 400, "Recuérdame debe ser booleano.")
    try:
        return create_login_session(request, data, remember)
    except Exception:
        # Rollback removes the new DB records; clear the in-memory credentials too
        # so response middleware cannot save a failed login as a live session.
        request.session.flush()
        raise


def create_login_session(request, data, remember):
    email = data["email"].strip().lower()
    # Lock account while checking and creating session: state/password changes serialize.
    with transaction.atomic():
        user = User.objects.select_for_update().filter(email=email).first()
        login_attempt(email)
        valid = (
            user.check_password(data["password"])
            if user and user.has_usable_password()
            else check_password(data["password"], DUMMY_HASH)
        )
        if not user or not valid or user.status != "active":
            login_attempt(email, "failure")
            event(request_audit_context(request), "login", user, "denied")
            return None
        login(request, user, backend="django.contrib.auth.backends.ModelBackend")
        moment = clock.now()
        session = LoginSession.objects.create(
            key=request.session.session_key,
            user=user,
            epoch=user.session_epoch,
            remember_me=remember,
            remember_expires_at=remember_expiry(moment) if remember else None,
            started_at=moment,
            activity_at=moment,
            **recognition(
                request.META.get("HTTP_USER_AGENT"),
                request.META.get("REMOTE_ADDR"),
                direct_ip=settings.ACCESS_SESSION_DIRECT_IP,
            ),
        )
        _, absolute = session_deadlines(session)
        request.session.set_expiry(absolute if remember else 0)
        request.session.save()
        request.access_session = session
        event(request_audit_context(request), "login", user)
        login_attempt(email, "success")
        return user


def logout_current(request):
    session = LoginSession.objects.filter(key=request.session.session_key).first()
    if session:
        session.revoked_at = clock.now()
        session.save(update_fields=["revoked_at"])
        event(request_audit_context(request), "logout", session.user)
    logout(request)
    return None


def record_activity(request):
    LoginSession.objects.filter(pk=request.access_session.pk, revoked_at__isnull=True).update(
        activity_at=clock.now()
    )
    return None


def revoke_own_sessions(request):
    with transaction.atomic():
        user = User.objects.select_for_update().get(pk=request.user.pk)
        revoke_sessions(user)
        event(request_audit_context(request), "sessions.revoke", user)
    request.session.flush()
    return None


def revoke_sessions(user):
    User.objects.filter(pk=user.pk).update(session_epoch=F("session_epoch") + 1)
    keys = LoginSession.objects.filter(user=user, revoked_at__isnull=True)
    Session.objects.filter(session_key__in=keys.values("key")).delete()
    keys.update(revoked_at=clock.now())


def authenticated(request):
    # Force loading the server session. A registry entry alone cannot resurrect
    # an expired/deleted Django session row.
    identity = request.session.get("_auth_user_id")
    key = request.session.session_key
    session = LoginSession.objects.filter(key=key).select_related("user").first() if key else None
    if not session or identity != str(session.user_id):
        raise AccessError("not_authenticated", 403, "Inicia sesión para continuar.")
    user = session.user
    request.audit_account = user
    if session.revoked_at or user.status != "active" or session.epoch != user.session_epoch:
        request.session.flush()
        raise AccessError("not_authenticated", 403, "Inicia sesión para continuar.")
    moment = clock.now()
    idle, absolute = session_deadlines(session)
    if moment >= absolute or moment >= idle:
        session.revoked_at = moment
        session.save(update_fields=["revoked_at"])
        request.session.flush()
        raise AccessError("session_expired", 403, "La sesión ha vencido. Inicia sesión de nuevo.")
    request.user = user
    request.access_session = session
    return user
