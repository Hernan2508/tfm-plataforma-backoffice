"""HTTP profile adapter; business validation and transactions remain in services."""

from django.http import HttpResponse

from . import profile_queries, profile_services
from .http_helpers import operation_context
from .representations import ProfileSerializer


def get_profile(request, data, resource_id):
    user = profile_queries.own_profile(operation_context(request))
    return ProfileSerializer(user).data, 200


def update_profile(request, data, resource_id):
    user = profile_services.update_profile(operation_context(request), data)
    return ProfileSerializer(user).data, 200


def upload_photo(request, data, resource_id):
    user = profile_services.replace_photo(operation_context(request), data["content"])
    return ProfileSerializer(user).data, 200


def delete_photo(request, data, resource_id):
    profile_services.delete_photo(operation_context(request))
    return None, 204


def get_photo(request, data, resource_id):
    content = profile_queries.authorized_photo(operation_context(request), resource_id)
    response = HttpResponse(content, content_type="image/jpeg")
    response["X-Content-Type-Options"] = "nosniff"
    return response, 200
