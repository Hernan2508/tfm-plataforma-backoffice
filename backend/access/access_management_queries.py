"""Scoped access editor options; no global organizational/resource catalog."""

from .access_management_services import target_access
from .access_options import administrative_scopes, area_options, permission_checker
from .authorization import grants
from .configuration_policy import permission_mutator
from .errors import AccessError
from .models import Membership
from .permission_catalog import catalog_resources, preserved_grants
from .validation import identifier


def editor_state(context, user_id, *, area_id=None):
    actor, target = target_access(context, user_id)
    actor_grants = list(grants(actor))

    roles = dict(
        Membership.objects.filter(user=actor, ended_at__isnull=True).values_list(
            "area__scope_id", "role"
        )
    )
    scopes = administrative_scopes(actor_grants, roles)
    can = permission_checker(actor_grants, roles)
    selected = Membership.objects.filter(user=target, ended_at__isnull=True).select_related("area")
    if area_id is None:
        selected = selected.filter(area__scope_id=target.scope_id).first()
    else:
        selected = selected.filter(area_id=identifier(area_id)).first()
        if selected is None or not can("accounts.read", selected.area.scope_id, None):
            raise AccessError("not_found", 404)
    access_area = selected.area if selected is not None else None
    access_scope = access_area.scope_id if access_area else target.scope_id
    supervisor = roles.get(access_scope) == "supervisor"
    origin_supervisor = roles.get(target.scope_id) == "supervisor"
    option_candidates = {access_scope} if supervisor else scopes

    def allowed_delta(grant):
        try:
            if origin_supervisor and (
                grant.scope_id != target.scope_id or not grant.capability.startswith("masters.")
            ):
                return False
            return can("capabilities.revoke", grant.scope_id, None) and can(
                grant.capability, grant.scope_id, grant.resource_id, True
            )
        except AccessError:
            return False

    can_read_permissions = can("capabilities.read", access_scope, None)
    option_scopes = (
        {scope for scope in option_candidates if can("capabilities.read", scope, None)}
        if can_read_permissions
        else set()
    )
    catalog = catalog_resources(option_scopes | {access_scope}) if can_read_permissions else []
    areas = area_options(option_scopes, can, supervisor=supervisor, catalog=catalog)
    membership_area_ids = [entry["area"]["id"] for entry in areas]
    if area_id is not None:
        areas = [entry for entry in areas if entry["area"]["id"] == str(access_area.pk)]
    all_current = list(grants(target).order_by("capability", "resource_id"))
    current = [grant for grant in all_current if grant.scope_id == access_scope]
    preserved = preserved_grants(current, catalog) if can_read_permissions else []
    archive_authority = all(allowed_delta(grant) for grant in all_current)
    return {
        "actor": actor,
        "target": target,
        "areas": areas,
        "access_area": access_area,
        "membership_area_ids": membership_area_ids,
        "can_update_area_access": bool(
            selected
            and access_scope in scopes
            and can_read_permissions
            and can("accounts.read", access_scope, None)
            and can("accounts.update", access_scope, None)
        ),
        "permissions": current if can_read_permissions else [],
        "preserved_permission_ids": [str(grant.pk) for grant in preserved],
        "can_read_permissions": can_read_permissions,
        "can_manage_permissions": can_read_permissions
        and access_scope == target.scope_id
        and permission_mutator(roles.get(access_scope), access_scope, actor_grants),
        "can_update": can("accounts.update", target.scope_id, None),
        "can_update_organization": (
            roles.get(target.scope_id) == "administrator"
            and target.scope_id in scopes
            and can("accounts.update", target.scope_id, None)
        ),
        "can_archive": can("accounts.deactivate", target.scope_id, None) and archive_authority,
        "can_reactivate": can("accounts.reactivate", target.scope_id, None),
        "external_access": can_read_permissions
        and any(grant.scope_id != target.scope_id for grant in all_current),
    }
