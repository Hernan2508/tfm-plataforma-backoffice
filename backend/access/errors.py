import uuid

from django.http import JsonResponse


class AccessError(Exception):
    def __init__(
        self,
        code,
        status=400,
        message="No se pudo completar la solicitud.",
        retry=None,
        *,
        account_id=None,
        scope_id=None,
    ):
        self.code, self.status, self.message, self.retry = code, status, message, retry
        self.account_id = account_id
        self.scope_id = scope_id
        self.audit_recorded = False

    def identify_account(self, account):
        """Internal audit metadata only; never serialized into an API error."""
        self.account_id = account.pk
        self.scope_id = account.scope_id
        return self


def error_response(request, error):
    response = JsonResponse(
        {
            "code": error.code,
            "message": error.message,
            "correlation_id": str(getattr(request, "correlation_id", uuid.uuid4())),
        },
        status=error.status,
    )
    if error.retry:
        response["Retry-After"] = str(error.retry)
    return response


def csrf_failure(request, reason=""):
    from django.db import DatabaseError

    from .models import AuditEvent

    try:
        AuditEvent.objects.create(
            action="csrf.reject",
            outcome="denied",
            correlation_id=getattr(request, "correlation_id", uuid.uuid4()),
            details={"operation_id": str(request.operation_id)}
            if getattr(request, "operation_id", None)
            else {},
        )
    except DatabaseError:
        return error_response(
            request, AccessError("service_unavailable", 503, "Persistencia no disponible.")
        )
    return error_response(
        request,
        AccessError("csrf_failed", 403, "Actualiza la protección CSRF y vuelve a intentarlo."),
    )
