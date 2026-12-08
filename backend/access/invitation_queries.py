"""Authorized options for reviewing a new invitation before account creation."""

from django.db import transaction

from .access_options import (
    administrative_scopes,
    area_options,
    options_projection,
    permission_checker,
)
from .authorization import grants
from .context import resolve_actor
from .errors import AccessError
from .models import Membership


@transaction.atomic
def invitation_options(context):
    actor = resolve_actor(context, for_update=True)
    rows = list(grants(actor))
    roles = dict(
        Membership.objects.filter(user=actor, ended_at__isnull=True).values_list(
            "area__scope_id", "role"
        )
    )
    can = permission_checker(rows, roles)
    scopes = {
        scope for scope in administrative_scopes(rows, roles) if can("accounts.create", scope, None)
    }
    if not scopes:
        raise AccessError("permission_denied", 403)
    return options_projection(area_options(scopes, can))
