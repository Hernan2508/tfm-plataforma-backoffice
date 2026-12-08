"""Authorized organizational projections, evidence-based invitations and access comparison."""

from django.conf import settings
from django.db.models import Q

from maestras.public import own_work_responsibilities

from . import clock
from .authorization import grants, require
from .configuration_policy import allowed_users, permission_mutator, require_target, role_in
from .configuration_queries import effective_grants
from .context import resolve_actor
from .errors import AccessError
from .models import Area, AuditEvent, Link, MailDelivery, Membership, SupervisorAssignment, User
from .queries import readable_master_ids
from .validation import identifier


def area_value(area):
    return {"id": str(area.pk), "code": area.code, "name": area.name} if area else None


def work_context(context):
    actor = resolve_actor(context)
    memberships = list(
        Membership.objects.filter(user=actor, ended_at__isnull=True)
        .select_related("area")
        .order_by("area_id")
    )
    areas = {row.area.scope_id: row.area for row in memberships}
    assignments = (
        SupervisorAssignment.objects.filter(
            member=actor, ended_at__isnull=True, area_id__in=[row.area_id for row in memberships]
        )
        .select_related("area", "supervisor")
        .order_by("area_id", "pk")
    )
    supervisors = [
        {
            "scope_id": str(row.area.scope_id),
            "area": area_value(row.area),
            "supervisor": {
                "id": str(row.supervisor_id),
                "display_name": row.supervisor.display_name,
            }
            if row.supervisor.status == "active" and row.supervisor.archived_at is None
            else None,
        }
        for row in assignments
    ]
    responsibilities = own_work_responsibilities(actor.pk, readable_master_ids(actor))
    missing = {row["scope_id"] for row in responsibilities} - set(areas)
    areas.update({area.scope_id: area for area in Area.objects.filter(scope_id__in=missing)})
    result = {
        "user_id": str(actor.pk),
        "primary_area": area_value(Area.objects.filter(scope_id=actor.scope_id).first()),
        "memberships": [
            {"id": str(row.pk), "area": area_value(row.area), "role": row.role}
            for row in memberships
        ],
        "supervisors": supervisors,
        "responsibilities": [
            {
                "master_id": str(row["master_id"]),
                "master_name": row["master_name"],
                "scope_id": str(row["scope_id"]),
                "area": area_value(areas[row["scope_id"]]),
            }
            for row in responsibilities
            if row["scope_id"] in areas
        ],
    }
    resolve_actor(context)
    # A revoked read cannot leave responsibility metadata in a completed response.
    visible = set(readable_master_ids(actor).values_list("id", flat=True))
    result["responsibilities"] = [
        row for row in result["responsibilities"] if identifier(row["master_id"]) in visible
    ]
    return result


def invitation_status(actor, target):
    accepted = (
        AuditEvent.objects.filter(account=target, action="invitation.confirm", outcome="success")
        .order_by("-occurred_at", "-pk")
        .values_list("occurred_at", flat=True)
        .first()
    )
    link = (
        Link.objects.filter(user=target, purpose="invitation", consumed_at__isnull=True)
        .order_by("-expires_at", "-pk")
        .first()
    )
    state = "unavailable"
    if target.status == "active" and accepted is not None:
        state = "activated"
    elif target.status == "pending" and link is not None and link.consumed_at is None:
        state = "expired" if link.expires_at <= clock.now() else "pending"
    can_resend = (
        target.status == "pending"
        and target.archived_at is None
        and (target.email.endswith(".test") or settings.ACCESS_MAIL_MODE == "gmail")
        and allowed_users(actor, "accounts.create").filter(pk=target.pk).exists()
    )
    delivery = (
        MailDelivery.objects.filter(user=target, purpose="invitation")
        .order_by("-created_at", "-pk")
        .first()
    )
    return {
        "state": state,
        "expires_at": link.expires_at if link and state in ("pending", "expired") else None,
        "activated_at": accepted if state == "activated" else None,
        "can_resend": can_resend,
        "delivery": {
            "transport": delivery.transport,
            "status": delivery.status,
            "attempts": delivery.attempts,
            "error_code": delivery.error_code or None,
            "created_at": delivery.created_at,
            "attempt_started_at": delivery.attempt_started_at,
            "accepted_at": delivery.accepted_at,
            "next_attempt_at": delivery.next_attempt_at if delivery.status == "retry" else None,
        }
        if delivery
        else None,
    }


def comparison_authority(context, ids, scope_id):
    actor = resolve_actor(context)
    targets = list(User.objects.filter(pk__in=ids).order_by("pk"))
    if len(targets) != 2:
        raise AccessError("not_found", 404)
    require(actor, "capabilities.read", scope_id, hidden=True)
    for target in targets:
        require_target(actor, target, "accounts.read")
        require_target(actor, target, "capabilities.read")
        if target.scope_id != scope_id or not (
            allowed_users(actor, "accounts.update").filter(pk=target.pk).exists()
            or permission_mutator(role_in(actor, scope_id), scope_id, list(grants(actor)))
        ):
            raise AccessError("not_found", 404)
    return actor, {target.pk: target for target in targets}


def comparison_state(actor, targets):
    return (
        tuple(
            User.objects.filter(pk__in=targets)
            .order_by("pk")
            .values_list("pk", "access_revision", "session_epoch", "status", "scope_id")
        ),
        tuple(
            grants(actor)
            .order_by("pk")
            .values_list("pk", "scope_id", "capability", "resource_id", "delegable")
        ),
        tuple(
            Membership.objects.filter(Q(user=actor) | Q(user_id__in=targets), ended_at__isnull=True)
            .order_by("pk")
            .values_list("pk", "role", "area_id")
        ),
        tuple(
            SupervisorAssignment.objects.filter(supervisor=actor, ended_at__isnull=True)
            .order_by("pk")
            .values_list("pk", "member_id", "area_id")
        ),
        tuple(
            tuple(
                grants(target)
                .order_by("pk")
                .values_list("pk", "capability", "scope_id", "resource_id", "delegable")
            )
            for target in targets.values()
        ),
    )


def compare_access(context, before_id, after_id, scope_id):
    before_id, after_id, scope_id = map(identifier, (before_id, after_id, scope_id))
    if before_id == after_id:
        raise AccessError("validation_error")
    actor, targets = comparison_authority(context, [before_id, after_id], scope_id)
    initial = comparison_state(actor, targets)
    visible_resources = set(readable_master_ids(actor).values_list("id", flat=True))
    actor_role = role_in(actor, scope_id)

    def permissions(target):
        rows = set()
        for grant, effective_scope in effective_grants(target):
            if grant.scope_id != scope_id:
                continue
            if actor_role == "supervisor" and not grant.capability.startswith("masters."):
                continue
            if grant.resource_id is not None and grant.resource_id not in visible_resources:
                continue
            rows.add(
                (
                    grant.capability,
                    str(scope_id),
                    str(grant.resource_id) if grant.resource_id else None,
                    grant.delegable,
                    effective_scope,
                )
            )
        return rows

    before, after = permissions(targets[before_id]), permissions(targets[after_id])
    result = {
        "scope_id": str(scope_id),
        "before": {
            "id": str(before_id),
            "display_name": targets[before_id].display_name,
            "revision": targets[before_id].access_revision,
        },
        "after": {
            "id": str(after_id),
            "display_name": targets[after_id].display_name,
            "revision": targets[after_id].access_revision,
        },
    }
    keys = ("capability", "scope_id", "resource_id", "delegable", "effective_scope")
    for name, rows in (
        ("common", before & after),
        ("added", after - before),
        ("removed", before - after),
    ):
        result[name] = [
            dict(zip(keys, value, strict=True))
            for value in sorted(rows, key=lambda row: (row[0], row[2] or "", row[3], row[4]))
        ]
    result["counts"] = {name: len(result[name]) for name in ("common", "added", "removed")}
    actor, current = comparison_authority(context, [before_id, after_id], scope_id)
    if initial != comparison_state(actor, current):
        raise AccessError("conflict", 409, "Los accesos cambiaron; vuelve a comparar.")
    return result
