"""Explicit local provisioning and credential checks; never implicit grants."""

from uuid import uuid4

from django.db import connection

from .access_management_rules import plan_hash, require_administrator
from .audit import event
from .authorization import grants, lock_scopes
from .context import audit_context
from .errors import AccessError
from .models import Grant, Master, Scope, User
from .session_services import revoke_sessions
from .tokens import invalidate_links
from .validation import bounded_text, identifier

PERSONAL_CAPABILITIES = {
    "masters.delegate",
    "masters.edit",
    "masters.export",
    "masters.import",
    "masters.publish",
    "masters.read",
    "masters.structure",
}
PERSONAL_PROVISION_REASON = "Aprovisionamiento local autorizado de Maestra Personal"


def prepare_local_master_resource(scope_id, name):
    if not connection.in_atomic_block:
        raise RuntimeError("Resource preparation requires an explicit transaction")
    scope_id = identifier(scope_id)
    if not Scope.objects.filter(pk=scope_id).exists():
        raise AccessError("not_found", 404)
    name = bounded_text(name, 150)
    if Master.objects.filter(scope_id=scope_id, name=name).exists():
        raise AccessError("conflict", 409, "Ya existe un recurso con ese nombre; no se adoptará.")
    resource = Master.objects.create(scope_id=scope_id, name=name)
    return {"id": resource.pk, "scope_id": resource.scope_id, "name": resource.name}


def _personal_access_seed(scope_id, responsible_id, matrix_id, *, lock):
    scope_id = identifier(scope_id)
    responsible_id = identifier(responsible_id)
    matrix_id = identifier(matrix_id)
    users = User.objects
    if lock:
        if not connection.in_atomic_block:
            raise RuntimeError("Personal provisioning requires an explicit transaction")
        lock_scopes([scope_id])
        users = users.select_for_update()
    actor = users.filter(
        pk=responsible_id, scope_id=scope_id, status="active", archived_at__isnull=True
    ).first()
    if actor is None or not Master.objects.filter(pk=matrix_id, scope_id=scope_id).exists():
        raise AccessError("not_found", 404)
    require_administrator(actor, scope_id)
    if Grant.objects.filter(
        scope_id=scope_id,
        capability__startswith="masters.",
        resource__isnull=True,
        revoked_at__isnull=True,
        user__status="active",
        user__archived_at__isnull=True,
    ).exists():
        raise AccessError("conflict", 409, "Revisa las concesiones generales del área.")
    permissions = list(
        grants(actor)
        .filter(
            scope_id=scope_id,
            resource_id=matrix_id,
            capability__in=PERSONAL_CAPABILITIES,
        )
        .order_by("capability")
        .values("capability", "delegable")
    )
    if {item["capability"] for item in permissions} != PERSONAL_CAPABILITIES:
        raise AccessError("permission_denied", 403, "Los permisos operativos de origen cambiaron.")
    plan = {
        "scope_id": str(scope_id),
        "responsible_id": str(responsible_id),
        "matrix_id": str(matrix_id),
        "grants": permissions,
    }
    return actor, {**plan, "plan_hash": plan_hash(plan)}


def plan_local_personal_access(scope_id, responsible_id, matrix_id, *, lock=False):
    """Inspect the seven existing permissions for the explicit local management command."""
    return _personal_access_seed(scope_id, responsible_id, matrix_id, lock=lock)[1]


def provision_local_personal_access(
    scope_id,
    responsible_id,
    matrix_id,
    personal_id,
    *,
    expected_plan_hash,
    catalog_created,
):
    """Seed only the new Personal resource inside the catalogue command's transaction."""
    actor, plan = _personal_access_seed(scope_id, responsible_id, matrix_id, lock=True)
    personal_id = identifier(personal_id)
    if (
        str(personal_id) == plan["matrix_id"]
        or not Master.objects.filter(
            pk=personal_id, scope_id=actor.scope_id, name="Maestra Personal"
        ).exists()
    ):
        raise AccessError("not_found", 404)
    if expected_plan_hash != plan["plan_hash"]:
        raise AccessError("conflict", 409, "El plan autorizado de Personal cambió.")
    existing = list(Grant.objects.filter(resource_id=personal_id).order_by("capability"))
    if not catalog_created:
        if len(existing) == len(plan["grants"]) and all(
            grant.user_id == actor.pk
            and grant.scope_id == actor.scope_id
            and grant.granted_by_id == actor.pk
            and grant.reason == PERSONAL_PROVISION_REASON
            and grant.revoked_at is None
            and grant.capability == item["capability"]
            and grant.delegable == item["delegable"]
            for grant, item in zip(existing, plan["grants"], strict=True)
        ):
            return 0
        raise AccessError("conflict", 409, "El catálogo de Personal existente requiere revisión.")
    if existing:
        raise AccessError("conflict", 409, "El recurso de Personal ya tiene historial de permisos.")
    created = Grant.objects.bulk_create(
        [
            Grant(
                user=actor,
                scope_id=actor.scope_id,
                resource_id=personal_id,
                granted_by=actor,
                reason=PERSONAL_PROVISION_REASON,
                **item,
            )
            for item in plan["grants"]
        ]
    )
    audit = audit_context(actor, uuid4())
    for grant in created:
        event(
            audit,
            "capability.grant",
            actor,
            reason=PERSONAL_PROVISION_REASON,
            details={
                "grant_id": str(grant.pk),
                "capability": grant.capability,
                "resource_id": str(personal_id),
                "delegable": grant.delegable,
            },
        )
    actor.access_revision += 1
    actor.save(update_fields=["access_revision"])
    revoke_sessions(actor)
    invalidate_links(actor)
    return len(created)


def verify_current_password(actor, password):
    if (
        not isinstance(password, str)
        or not 1 <= len(password) <= 1024
        or not actor.check_password(password)
    ):
        raise AccessError("permission_denied", 403, "La contraseña actual no es válida.")
