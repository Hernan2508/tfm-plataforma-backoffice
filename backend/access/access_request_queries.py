"""Full-original-area visibility, applied in SQL before all counts and projections."""

from django.db.models import Exists, OuterRef

from .models import AccessRequest, AccessRequestArea, Area, Grant, Membership, User

CODES = ("COM", "STC")
REVIEW_STATES = ("pending_review", "approved", "rejected")


def configured_areas():
    return Area.objects.filter(code__in=CODES).order_by("code", "pk")


def authorized_area_ids(actor):
    if actor.status != "active" or actor.archived_at is not None:
        return Area.objects.none().values("pk")
    areas = configured_areas().filter(
        pk__in=Membership.objects.filter(
            user_id=actor.pk, role="administrator", ended_at__isnull=True
        ).values("area_id")
    )
    for capability in ("accounts.read", "accounts.create"):
        areas = areas.filter(
            scope_id__in=Grant.objects.filter(
                user_id=actor.pk,
                capability=capability,
                resource__isnull=True,
                revoked_at__isnull=True,
            ).values("scope_id")
        )
    return areas.values("pk")


def visible_requests(actor):
    forbidden = AccessRequestArea.objects.filter(request_id=OuterRef("pk")).exclude(
        area_id__in=authorized_area_ids(actor)
    )
    present = AccessRequestArea.objects.filter(request_id=OuterRef("pk"))
    return (
        AccessRequest.objects.filter(status__in=REVIEW_STATES, verified_at__isnull=False)
        .annotate(_forbidden=Exists(forbidden), _present=Exists(present))
        .filter(_forbidden=False, _present=True)
    )


def review_recipients(request_id):
    rows = list(AccessRequestArea.objects.filter(request_id=request_id).select_related("area"))
    if not rows or any(row.area.code not in CODES for row in rows):
        return []
    owners = User.objects.filter(status="active", archived_at__isnull=True)
    for row in rows:
        owners = owners.filter(
            pk__in=Membership.objects.filter(
                area_id=row.area_id, role="administrator", ended_at__isnull=True
            ).values("user_id")
        )
        for capability in ("accounts.read", "accounts.create"):
            owners = owners.filter(
                pk__in=Grant.objects.filter(
                    scope_id=row.area.scope_id,
                    capability=capability,
                    resource__isnull=True,
                    revoked_at__isnull=True,
                ).values("user_id")
            )
    return list(owners.order_by("pk").values_list("pk", flat=True))


def area_dto(area):
    return {"id": str(area.pk), "code": area.code, "name": area.name}


def summary(item):
    from .access_request_rules import unseal

    private = unseal("submission", item.encrypted_payload)
    rows = list(item.requested_area_rows.select_related("area").order_by("area__code", "area_id"))
    return {
        "id": str(item.pk),
        "revision": item.revision,
        "status": item.status,
        "requested_areas": [area_dto(row.area) for row in rows],
        "approved_areas": [area_dto(row.area) for row in rows if row.approved],
        "created_at": item.created_at.isoformat(),
        "verified_at": item.verified_at.isoformat(),
        "decided_at": item.decided_at.isoformat() if item.decided_at else None,
        **{key: private[key] for key in ("first_name", "last_name", "email")},
    }


def detail(item, actor):
    from .access_request_rules import unseal
    from .configuration_detail_queries import invitation_status
    from .models import AccessRequestMail

    data = summary(item)
    data.update(
        reason=unseal("submission", item.encrypted_payload)["reason"],
        decision_reason=unseal("decision", item.encrypted_decision)["reason"]
        if item.encrypted_decision
        else "",
        decided_by=str(item.decided_by_id) if item.decided_by_id else None,
        verification_delivery=None,
        account=None,
    )
    mail = (
        AccessRequestMail.objects.filter(verification__request=item)
        .order_by("-verification__generation")
        .first()
    )
    if mail:
        data["verification_delivery"] = {
            key: getattr(mail, key) for key in ("transport", "status", "attempts")
        }
        data["verification_delivery"]["error_code"] = mail.error_code or None
        for key in ("created_at", "attempt_started_at", "accepted_at", "next_attempt_at"):
            value = getattr(mail, key)
            data["verification_delivery"][key] = value.isoformat() if value else None
    if item.approved_user_id:
        account = item.approved_user
        data["account"] = {
            "id": str(account.pk),
            "status": account.status,
            "invitation": invitation_status(actor, account),
        }
    return data
