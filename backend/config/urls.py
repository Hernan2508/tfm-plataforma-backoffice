from django.http import JsonResponse
from django.urls import include, path

from access.api import endpoint
from access.contracts import schema_document


def health(request):
    """Process liveness; not readiness of external dependencies."""
    return JsonResponse({"status": "ok"})


urlpatterns = [
    path("health", health),
    path("ready", endpoint({"get": "getReadiness"})),
    path("api/schema/", schema_document, name="access-schema"),
    path("api/v1/", include("access.urls")),
    path("api/v1/", include("notifications.urls")),
    path("api/v1/", include("maestras.urls")),
    path("api/v1/", include("operations.urls")),
    path("api/v1/", include("workloads.urls")),
]
