"""Authorized read querysets; no transaction or mutation orchestration."""

from django.db.models import Case, CharField, Count, F, Prefetch, Q, Value, When
from django.db.models.functions import Coalesce

from .authorization import grants
from .context import resolve_actor
from .errors import AccessError
from .models import AuditEvent, Grant, Master, Membership, Scope, User
from .profile_queries import with_photo_metadata
from .validation import identifier


def visible_scopes(user, capability):
    from .configuration_policy import configuration_scope_ids

    if not capability.startswith("masters."):
        return configuration_scope_ids(user, capability)
    return (
        grants(user)
        .filter(capability=capability, resource__isnull=True)
        .values_list("scope_id", flat=True)
    )


def identity_scopes(user):
    """Names for own scope and current grants only, including resource-scoped grants."""
    return (
        Scope.objects.filter(Q(pk=user.scope_id) | Q(pk__in=grants(user).values("scope_id")))
        .values("id")
        .annotate(name=Coalesce("area__name", Value("Área sin configurar")))
        .order_by("name", "id")
    )


def with_visible_memberships(queryset, actor):
    memberships = visible_memberships(actor)
    return queryset.prefetch_related(
        Prefetch("area_memberships", queryset=memberships, to_attr="visible_area_memberships")
    )


def visible_memberships(actor):
    from .configuration_policy import admin_scopes

    return (
        Membership.objects.filter(ended_at__isnull=True)
        .filter(
            Q(user_id=actor.pk)
            | (
                Q(area__scope_id__in=visible_scopes(actor, "accounts.read"))
                & (
                    Q(area__scope_id__in=admin_scopes(actor))
                    | Q(user__scope_id=F("area__scope_id"))
                )
            )
        )
        .select_related("area")
        .order_by("area__code", "id")
    )


def get_account(context, account_id, capability):
    actor = resolve_actor(context)
    account_id = identifier(account_id)
    account = with_visible_memberships(
        with_photo_metadata(allowed_account_queryset(actor, capability).filter(pk=account_id)),
        actor,
    ).first()
    if account is None:
        raise AccessError("not_found", 404)
    return account


def list_accounts(context, *, search="", scope_id=None, status=None, archived="exclude"):
    actor = resolve_actor(context)
    scope_id = identifier(scope_id, optional=True)
    if (
        not isinstance(search, str)
        or status not in (None, "pending", "active", "inactive")
        or archived not in ("exclude", "only", "all")
    ):
        raise AccessError("validation_error")
    scopes = list(visible_scopes(actor, "accounts.read"))
    if not scopes:
        raise AccessError("permission_denied", 403)
    qs = with_visible_memberships(
        with_photo_metadata(allowed_account_queryset(actor, "accounts.read")), actor
    )
    if archived != "all":
        qs = qs.filter(archived_at__isnull=archived == "exclude")
    if scope_id is not None:
        qs = qs.filter(scope_id=scope_id)
    if status is not None:
        qs = qs.filter(status=status)
    if search:
        qs = qs.filter(Q(display_name__icontains=search) | Q(email__icontains=search))
    return qs


def allowed_account_queryset(actor, capability):
    from .configuration_policy import allowed_users

    return allowed_users(actor, capability)


def accounts_summary(context, *, search="", scope_id=None, archived="exclude"):
    queryset = list_accounts(context, search=search, scope_id=scope_id, archived=archived)
    return queryset.aggregate(
        total=Count("pk"),
        active=Count("pk", filter=Q(status="active")),
        pending=Count("pk", filter=Q(status="pending")),
        inactive=Count("pk", filter=Q(status="inactive")),
    )


def list_grants(context, *, scope_id=None, user_id=None, resource_id=None):
    actor = resolve_actor(context)
    filters = {
        key: identifier(value)
        for key, value in {
            "scope_id": scope_id,
            "user_id": user_id,
            "resource_id": resource_id,
        }.items()
        if value is not None
    }
    scopes = list(visible_scopes(actor, "capabilities.read"))
    if not scopes:
        raise AccessError("permission_denied", 403)
    qs = Grant.objects.filter(scope_id__in=scopes, revoked_at__isnull=True).filter(**filters)
    from .configuration_policy import allowed_users

    qs = qs.filter(user_id__in=allowed_users(actor, "capabilities.read").values("pk"))
    return qs


def list_access_events(context, *, scope_id=None):
    actor = resolve_actor(context)
    scope_id = identifier(scope_id, optional=True)
    scopes = list(visible_scopes(actor, "audit.read"))
    if not scopes:
        raise AccessError("permission_denied", 403)
    qs = AuditEvent.objects.filter(
        Q(scope_id__in=scopes) | Q(scope__isnull=True, actor__isnull=True, account__isnull=True)
    ).annotate(
        actor_display_name=Case(
            When(actor__scope_id__in=scopes, then=F("actor__display_name")),
            default=Value(None),
            output_field=CharField(),
        ),
        account_display_name=Case(
            When(account__scope_id__in=scopes, then=F("account__display_name")),
            default=Value(None),
            output_field=CharField(),
        ),
    )
    if scope_id is not None:
        qs = qs.filter(scope_id=scope_id)
    return qs


def list_masters(context):
    actor = resolve_actor(context)
    results = []
    for master in Master.objects.all():
        capabilities = list(
            grants(actor)
            .filter(scope_id=master.scope_id, capability__startswith="masters.")
            .filter(Q(resource__isnull=True) | Q(resource=master))
            .values_list("capability", flat=True)
            .distinct()
        )
        if capabilities:
            results.append(
                {
                    "id": str(master.id),
                    "scope_id": str(master.scope_id),
                    "name": master.name,
                    "synthetic": True,
                    "capabilities": capabilities,
                    "available_operations": [],
                }
            )
    return results


def master_resource(resource_id):
    """Public resource metadata; callers must enforce their operation permission."""
    return Master.objects.filter(pk=resource_id).values("id", "scope_id", "name").first()


def user_summary(user_id, *, for_update=False):
    queryset = User.objects.select_for_update() if for_update else User.objects
    return queryset.filter(pk=user_id).values("id", "scope_id", "status", "display_name").first()


def user_identities(user_ids):
    """Public bulk identity projection for already-authorized domain metadata."""
    return {
        value["id"]: value
        for value in User.objects.filter(pk__in=user_ids).values("id", "display_name")
    }


def responsibility_people(scope_id, *, search="", user_ids=None, for_update=False):
    """Identity-only scoped candidates; caller must authorize masters.delegate."""
    members = Membership.objects.filter(area__scope_id=scope_id, ended_at__isnull=True).values(
        "user_id"
    )
    queryset = User.objects.filter(
        Q(scope_id=scope_id) | Q(pk__in=members), status="active", archived_at__isnull=True
    )
    if user_ids is not None:
        queryset = queryset.filter(pk__in=user_ids)
    if search:
        queryset = queryset.filter(display_name__icontains=search)
    if for_update:
        queryset = queryset.select_for_update()
    return queryset.order_by("pk" if for_update else "display_name", "pk").values(
        "id", "display_name"
    )


def roles_in_area(scope_id, user_ids):
    """Current organizational roles only; no interpretation of capability grants."""
    return dict(
        Membership.objects.filter(
            area__scope_id=scope_id, user_id__in=user_ids, ended_at__isnull=True
        ).values_list("user_id", "role")
    )


def responsibility_emails(scope_id, user_ids):
    """Scoped contact projection for authorized, currently designated responsibles only."""
    return dict(responsibility_people(scope_id, user_ids=user_ids).values_list("id", "email"))


def readable_master_ids(actor):
    return authorized_master_ids(actor, "masters.read")


def authorized_master_ids(actor, capability):
    current = grants(actor).filter(capability=capability)
    return Master.objects.filter(
        Q(scope_id__in=current.filter(resource__isnull=True).values("scope_id"))
        | Q(id__in=current.filter(resource__scope_id=F("scope_id")).values("resource_id"))
    ).values("id")


def master_work_access_state(actor):
    """Fresh grant fingerprint for bounded personal work reads; no cached authority."""
    return tuple(
        grants(actor)
        .filter(
            capability__in=("masters.read", "masters.edit", "masters.import", "masters.publish")
        )
        .order_by("id")
        .values_list("id", "capability", "scope_id", "resource_id", "resource__scope_id")
    )


def master_names(master_ids):
    return dict(Master.objects.filter(pk__in=master_ids).values_list("id", "name"))


def audit_summaries(event_ids):
    return AuditEvent.objects.filter(pk__in=event_ids).values(
        "id", "actor_id", "action", "outcome", "occurred_at", "correlation_id"
    )


def authorized_notice_recipient_ids(scope_id, resource_id, candidates):
    """Current active recipients with an explicit role and read grant, in one scoped query."""
    read = (
        Grant.objects.filter(scope_id=scope_id, capability="masters.read", revoked_at__isnull=True)
        .filter(Q(resource__isnull=True) | Q(resource_id=resource_id))
        .values("user_id")
    )
    return list(
        User.objects.filter(
            pk__in=candidates,
            status="active",
            archived_at__isnull=True,
            area_memberships__ended_at__isnull=True,
            area_memberships__area__scope_id=scope_id,
            area_memberships__role__in=["administrator", "supervisor", "operator", "viewer"],
        )
        .filter(pk__in=read)
        .values_list("pk", flat=True)
        .distinct()
    )


def mail_operational_counts():
    from datetime import timedelta

    from . import clock
    from .models import MailDelivery, RecoveryRequest

    now = clock.now()
    from django.conf import settings

    window = now - timedelta(seconds=settings.OPS_RECENT_FAILURE_SECONDS)
    active = MailDelivery.objects.filter(status__in=["pending", "retry", "sending"])
    due = active.filter(next_attempt_at__lte=now)
    oldest = active.order_by("created_at").values_list("created_at", flat=True).first()
    oldest_due = due.order_by("next_attempt_at").values_list("next_attempt_at", flat=True).first()
    recent = Q(attempt_started_at__gte=window) | Q(
        attempt_started_at__isnull=True, created_at__gte=window
    )
    return {
        "mail_pending": active.count(),
        "mail_recovery_pending": RecoveryRequest.objects.filter(status="pending").count(),
        "mail_oldest_pending_seconds": max(0, int((now - oldest).total_seconds()))
        if oldest
        else None,
        "mail_oldest_due_seconds": max(0, int((now - oldest_due).total_seconds()))
        if oldest_due
        else None,
        "mail_uncertain": MailDelivery.objects.filter(status="uncertain").count(),
        "mail_failed": MailDelivery.objects.filter(status="failed").count(),
        "mail_uncertain_recent": MailDelivery.objects.filter(recent, status="uncertain").count(),
        "mail_failed_recent": MailDelivery.objects.filter(recent, status="failed").count(),
    }


def access_retention_counts():
    from .models import (
        AccessRequest,
        AccessRequestMail,
        AuditEvent,
        LoginSession,
        MailDelivery,
        RecoveryRequest,
    )

    return {
        name: model.objects.count()
        for name, model in {
            "audit_history": AuditEvent,
            "mail_intents": MailDelivery,
            "access_requests": AccessRequest,
            "access_request_mail_intents": AccessRequestMail,
            "mail_recovery_intents": RecoveryRequest,
            "login_sessions": LoginSession,
        }.items()
    }


def access_request_mail_operational_counts():
    from datetime import timedelta

    from django.conf import settings

    from . import clock
    from .models import AccessRequestMail

    now = clock.now()
    window = now - timedelta(seconds=settings.OPS_RECENT_FAILURE_SECONDS)
    active = AccessRequestMail.objects.filter(status__in=["pending", "retry", "sending"])
    due = active.filter(next_attempt_at__lte=now)
    oldest = due.order_by("next_attempt_at").values_list("next_attempt_at", flat=True).first()
    recent = Q(attempt_started_at__gte=window) | Q(
        attempt_started_at__isnull=True, created_at__gte=window
    )
    return {
        "access_request_mail_pending": active.count(),
        "access_request_mail_failed": AccessRequestMail.objects.filter(status="failed").count(),
        "access_request_mail_uncertain": AccessRequestMail.objects.filter(
            status="uncertain"
        ).count(),
        "access_request_mail_failed_recent": AccessRequestMail.objects.filter(
            recent, status="failed"
        ).count(),
        "access_request_mail_uncertain_recent": AccessRequestMail.objects.filter(
            recent, status="uncertain"
        ).count(),
        "access_request_mail_oldest_due_seconds": max(0, int((now - oldest).total_seconds()))
        if oldest
        else None,
    }
