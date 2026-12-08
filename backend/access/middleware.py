import uuid

from django.core.exceptions import DisallowedHost

from .errors import AccessError, error_response


class CorrelationMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        request.correlation_id = uuid.uuid4()
        request.operation_id = uuid.uuid4()
        try:
            request.get_host()
        except DisallowedHost:
            return error_response(
                request, AccessError("validation_error", 400, "Origen no permitido.")
            )
        response = self.get_response(request)
        response["X-Correlation-ID"] = str(request.correlation_id)
        response["Cache-Control"] = "no-store"
        response["Referrer-Policy"] = "no-referrer"
        return response
