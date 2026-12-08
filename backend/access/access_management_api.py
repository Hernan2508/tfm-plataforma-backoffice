"""Contract projections and HTTP adapters for scoped user access management."""

from . import access_management_queries as queries
from .access_management_rules import ordered, permission_dto
from .access_management_services import confirm_access, preview_access
from .access_options import options_projection
from .archive_services import archive_account
from .configuration_detail_queries import invitation_status
from .errors import AccessError
from .http_helpers import operation_context
from .models import Area, Link, LoginSession, Membership
from .representations import GrantSerializer, UserSerializer


def area_dto(area):
    return {"id": str(area.pk), "code": area.code, "name": area.name} if area else None


def membership_dto(member):
    return {"id": str(member.pk), "area": area_dto(member.area), "role": member.role}


def get_management(request, data, user_id):
    if set(request.GET) - {"area_id"} or any(
        len(request.GET.getlist(key)) != 1 for key in request.GET
    ):
        raise AccessError("validation_error", 400)
    state = queries.editor_state(
        operation_context(request), user_id, area_id=request.GET.get("area_id")
    )
    target = state["target"]
    options = options_projection(state["areas"], include_templates=state["can_read_permissions"])
    visible_ids = state["membership_area_ids"]
    members = list(
        Membership.objects.filter(user=target, ended_at__isnull=True).select_related("area")
    )
    blockers = []
    from maestras.public import has_current_responsibility

    if len(members) > 1:
        blockers.append(
            {
                "code": "move_multiple_memberships",
                "message": "El traslado requiere revisar membresías activas.",
            }
        )
    responsible = has_current_responsibility(target.pk)
    if responsible:
        blockers.append(
            {
                "code": "move_master_responsibility",
                "message": "Trasladar o archivar requiere reasignar la responsabilidad vigente.",
            }
        )
    if target.archived_at:
        blockers.append({"code": "archived", "message": "Cuenta archivada."})
    if state["external_access"]:
        blockers.append(
            {
                "code": "move_external_access",
                "message": "El traslado requiere revisar accesos externos.",
            }
        )
    actions = (
        ["preview", "confirm"]
        if state["can_manage_permissions"]
        or state["can_update_organization"]
        or state["can_update_area_access"]
        else []
    )
    if state["can_update_area_access"]:
        actions.append("update_area_access")
    if state["can_update"]:
        actions.append("update_names")
    if state["can_update_organization"]:
        actions.append("update_organization")
    if not responsible and state["can_archive"]:
        actions.append("archive")
    if target.status == "inactive":
        actions = []
        if state["can_reactivate"]:
            actions.append("reactivate")
        if not target.archived_at and not responsible and state["can_archive"]:
            actions.append("archive")
    return {
        "user_id": str(target.pk),
        "revision": target.access_revision,
        "primary_area": area_dto(Area.objects.filter(scope_id=target.scope_id).first()),
        "access_area": area_dto(state["access_area"]),
        "memberships": [membership_dto(m) for m in members if str(m.area_id) in visible_ids],
        "manageable_areas": options["areas"],
        "role_templates": options["role_templates"],
        "permissions": GrantSerializer(state["permissions"], many=True).data,
        "preserved_permission_ids": state["preserved_permission_ids"],
        "available_actions": actions,
        "blockers": blockers,
        "invitation": invitation_status(state["actor"], target),
    }, 200


def preview_management(request, data, user_id):
    try:
        plan = preview_access(operation_context(request), user_id, data)
    except AccessError as error:
        # This read-only command intentionally suppresses common error-audit writes.
        error.audit_recorded = True
        raise
    target, area = plan["target"], plan["area"]
    revoke = bool(
        plan["organization_change"]
        or plan["moving"]
        or plan["remove"]
        or plan["add"]
        or plan["assignment_closures"]
    )
    from .queries import visible_scopes

    scopes = set(visible_scopes(plan["actor"], "accounts.read"))
    before = [m for m in plan["memberships"] if m.area.scope_id in scopes]
    changed_scope = area.scope_id if plan["mode"] == "area_access" else target.scope_id
    after = [
        {"area": area_dto(m.area), "role": m.role}
        for m in before
        if m.area.scope_id != changed_scope
    ]
    if plan["mode"] == "permissions":
        after = [{"area": area_dto(m.area), "role": m.role} for m in before]
    else:
        after.append({"area": area_dto(area), "role": plan["role"]})
    return {
        "revision": target.access_revision,
        "plan_hash": plan["hash"],
        "can_confirm": True,
        "blockers": [],
        "mode": plan["mode"],
        "effects": {
            "assignments_to_end": [
                {
                    "id": str(a.pk),
                    "area_id": str(a.area_id),
                    "supervisor_id": str(a.supervisor_id),
                    "member_id": str(a.member_id),
                }
                for a in plan["assignment_closures"]
            ],
            "assignment_count_to_end": len(plan["assignment_closures"]),
            "primary_area_before": area_dto(Area.objects.filter(scope_id=target.scope_id).first()),
            "primary_area_after": area_dto(Area.objects.filter(scope_id=target.scope_id).first())
            if plan["mode"] == "area_access"
            else area_dto(area),
            "memberships_before": [membership_dto(m) for m in before],
            "memberships_after": after,
            "grants_to_add": [permission_dto(key) for key in ordered(plan["add"])],
            "grants_to_revoke": GrantSerializer(plan["remove"], many=True).data,
            "sessions_to_close": LoginSession.objects.filter(
                user_id__in=plan["revocation_users"], revoked_at__isnull=True
            ).count()
            if revoke
            else 0,
            "links_to_invalidate": Link.objects.filter(
                user_id__in=plan["revocation_users"], consumed_at__isnull=True
            ).count()
            if revoke
            else 0,
        },
    }, 200


def confirm_management(request, data, user_id):
    target = confirm_access(operation_context(request), user_id, data)
    return {
        "user": UserSerializer(target, context={"actor": request.user}).data,
        "revision": target.access_revision,
    }, 200


def archive(request, data, user_id):
    target = archive_account(operation_context(request), user_id, data)
    return UserSerializer(target, context={"actor": request.user}).data, 200
