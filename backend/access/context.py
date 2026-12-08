"""Explicit user-operation and audit contexts; no implicit task/system authority."""

from dataclasses import dataclass, field
from uuid import UUID, uuid4

from .errors import AccessError
from .models import User


@dataclass(frozen=True)
class AuditContext:
    correlation_id: UUID
    actor_id: UUID | None = None
    scope_id: UUID | None = None
    operation_id: UUID | None = None

    def __post_init__(self):
        if not isinstance(self.correlation_id, UUID):
            raise AccessError("validation_error", 400, "Falta una correlación válida.")
        for value in (self.actor_id, self.scope_id, self.operation_id):
            if value is not None and not isinstance(value, UUID):
                raise AccessError("validation_error")


@dataclass(frozen=True)
class OperationContext:
    actor_id: UUID
    session_epoch: int
    correlation_id: UUID
    operation_id: UUID = field(default_factory=uuid4)

    def __post_init__(self):
        if (
            not isinstance(self.actor_id, UUID)
            or type(self.session_epoch) is not int
            or self.session_epoch < 0
            or not isinstance(self.correlation_id, UUID)
            or not isinstance(self.operation_id, UUID)
        ):
            raise AccessError("not_authenticated", 403, "Se requiere contexto de usuario válido.")

    def audit(self, actor):
        return AuditContext(self.correlation_id, self.actor_id, actor.scope_id, self.operation_id)


def resolve_actor(context, *, for_update=False, invalid_code="not_authenticated"):
    if not isinstance(context, OperationContext):
        raise AccessError("not_authenticated", 403, "Se requiere contexto de usuario válido.")
    queryset = User.objects.select_for_update() if for_update else User.objects
    actor = queryset.filter(pk=context.actor_id).first()
    if actor is None or actor.status != "active" or actor.session_epoch != context.session_epoch:
        raise AccessError(invalid_code, 403, "Inicia sesión para continuar.")
    return actor


def audit_context(user, correlation_id, operation_id=None):
    """Explicit identity snapshot for logging, including anonymous access flows."""
    if getattr(user, "is_authenticated", False):
        return AuditContext(correlation_id, user.pk, user.scope_id, operation_id)
    return AuditContext(correlation_id, operation_id=operation_id)
