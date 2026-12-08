"""Minimal access audit events with explicit identity and correlation."""

from functools import wraps

from .context import AuditContext, OperationContext
from .errors import AccessError
from .models import AuditEvent, User


def event(
    context,
    action,
    account=None,
    outcome="success",
    scope=None,
    reason="",
    *,
    account_id=None,
    scope_id=None,
    details=None,
):
    if not isinstance(context, AuditContext):
        raise AccessError("validation_error", 400, "Se requiere contexto explícito de auditoría.")
    if account is not None:
        account_id = account.pk
    if scope is not None:
        scope_id = scope.pk
    elif scope_id is None:
        scope_id = account.scope_id if account is not None else context.scope_id
    recorded_details = dict(details or {})
    # Reserved server context: payload details cannot supply or replace the operation identity.
    recorded_details.pop("operation_id", None)
    if context.operation_id is not None:
        recorded_details["operation_id"] = str(context.operation_id)
    return AuditEvent.objects.create(
        actor_id=context.actor_id,
        account_id=account_id,
        scope_id=scope_id,
        action=action,
        outcome=outcome,
        correlation_id=context.correlation_id,
        reason=reason,
        details=recorded_details,
    )


def audited_operation(action):
    """Keep denied command audit outside the rolled-back business transaction."""

    def decorate(operation):
        @wraps(operation)
        def run(context, *args, **kwargs):
            try:
                return operation(context, *args, **kwargs)
            except AccessError as error:
                if isinstance(context, OperationContext) and not error.audit_recorded:
                    actor = User.objects.filter(pk=context.actor_id).first()
                    audit = AuditContext(
                        context.correlation_id,
                        actor.pk if actor is not None else None,
                        actor.scope_id if actor is not None else None,
                        context.operation_id,
                    )
                    event(
                        audit,
                        action,
                        outcome=error.code,
                        account_id=error.account_id,
                        scope_id=error.scope_id,
                    )
                    error.audit_recorded = True
                raise

        return run

    return decorate
