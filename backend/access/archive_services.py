"""Logical account archive with explicit revocation authority and retained history."""

from django.db import transaction

from . import clock
from .access_management_rules import (
    grant_key,
    protect_final_administrators,
    require_delta_authority,
    revision,
)
from .access_management_services import apply_permission_delta, organization_guard, target_access
from .audit import audited_operation, event
from .authorization import grants, require
from .configuration_policy import require_supervisor_permission_ceiling
from .errors import AccessError
from .session_services import revoke_sessions
from .team_services import assignment_effects, close_assignments
from .tokens import invalidate_links
from .validation import optional_reason


@audited_operation("archiveUser")
@transaction.atomic
def archive_account(context, user_id, data):
    actor, target = target_access(context, user_id, write=True, capability="accounts.deactivate")
    require(actor, "accounts.deactivate", target.scope_id, hidden=True)
    revision(target.access_revision, data.get("expected_revision"))
    reason = optional_reason(data.get("reason"))
    if target.archived_at is not None:
        raise AccessError("conflict", 409, "La cuenta ya está archivada.")
    organization_guard(target, archive=True)
    current = list(grants(target))
    for grant in current:
        require_supervisor_permission_ceiling(actor, target, grant.scope_id, grant.capability)
        require_delta_authority(actor, grant.scope_id, grant_key(grant), revoke=True)
    protect_final_administrators(target, current, current, set(), target.scope_id, archive=True)
    apply_permission_delta(context, actor, target, current, set(), target.scope_id, reason)
    close_assignments(
        context, actor, assignment_effects(target, closing=True), exclude_revision_user=target.pk
    )
    revoke_sessions(target)
    invalidate_links(target)
    target.status = "inactive"
    target.archived_at, target.archived_by = clock.now(), actor
    target.access_revision += 1
    target.save(update_fields=["status", "archived_at", "archived_by", "access_revision"])
    event(context.audit(actor), "account.archive", target, reason=reason)
    return target
