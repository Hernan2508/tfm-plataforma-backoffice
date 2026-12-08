"""Contract schema validation; URL dispatch is declared separately."""

import json
from functools import lru_cache
from pathlib import Path

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.http import HttpResponse
from django.views.decorators.http import require_GET
from jsonschema import Draft202012Validator, FormatChecker

from .errors import AccessError, error_response
from .read_query_input import READ_QUERY_OPERATIONS, load_read_body


@require_GET
def schema_document(request):
    """Serve the configured contract bytes, without generation or business access."""
    try:
        document = Path(settings.OPENAPI_PATH).read_bytes()
    except OSError:
        return error_response(
            request,
            AccessError("service_unavailable", 503, "La documentación no está disponible."),
        )
    return HttpResponse(document, content_type="application/json")


@lru_cache(maxsize=1)
def contract():
    return json.loads(Path(settings.OPENAPI_PATH).read_text(encoding="utf-8-sig"))


def validate_input(request, operation):
    structured_read = operation.get("operationId") in READ_QUERY_OPERATIONS | {
        "createMasterJob",
        "discardMasterDraft",
        "discardMasterImport",
        "archiveMasterSource",
        "archiveMasterVersion",
        "previewMasterConflicts",
        "createMasterImportDiagnosticsReportJob",
        "cancelOperationJob",
        "updateNotificationPreferences",
        "submitAccessRequest",
        "resendAccessRequestVerification",
        "confirmAccessRequestEmail",
        "approveAccessRequest",
        "rejectAccessRequest",
    }
    max_bytes = {"previewMasterConflicts": 2097152, "approveAccessRequest": 128 * 1024}.get(
        operation.get("operationId"), 8192
    )
    if structured_read and len(request.body) > max_bytes:
        raise AccessError(
            "validation_error",
            413 if max_bytes == 2097152 else 400,
            "La consulta supera el límite permitido.",
        )
    if operation.get("operationId") in {"batchMasterDraftRows", "batchMasterImportRows"}:
        from maestras.public import batch_body_limit

        if len(request.body) > batch_body_limit():
            raise AccessError("validation_error", 413)
    schema = (
        operation.get("requestBody", {})
        .get("content", {})
        .get("application/json", {})
        .get("schema")
    )
    if not schema:
        if request.body and request.body not in (b"{}", b""):
            raise AccessError("validation_error")
        return {}
    # Password lengths are explicit adjustable local policy, not hidden literals.
    schema = json.loads(json.dumps(schema))
    # Detached request schemas still resolve local references from the one OpenAPI document.
    schema["components"] = contract().get("components", {})
    for field in ("new_password", "new_password_confirm", "password", "current_password"):
        if field in schema.get("properties", {}):
            schema["properties"][field]["maxLength"] = settings.POLICY["password_max_length"]
            if field.startswith("new_"):
                schema["properties"][field]["minLength"] = settings.POLICY["password_min_length"]
    if request.content_type != "application/json":
        raise AccessError("validation_error", 400, "Se requiere JSON.")
    try:
        data = (
            load_read_body(request.body, max_bytes=max_bytes)
            if structured_read
            else json.loads(request.body)
        )
    except (ValueError, UnicodeError):
        raise AccessError("validation_error")
    if isinstance(data, dict):
        if operation.get("operationId") == "updateProfile" and any(
            isinstance(value, str) and any(ord(char) < 32 or ord(char) == 127 for char in value)
            for value in data.values()
        ):
            raise AccessError("validation_error", 400, "El texto contiene caracteres no admitidos.")
        for field in (
            "email",
            "display_name",
            "first_name",
            "last_name",
            "reason",
            "city",
            "phone",
            "extension",
            "job_title",
        ):
            if field in data and isinstance(data[field], str):
                data[field] = data[field].strip()
        if isinstance(data.get("email"), str):
            data["email"] = data["email"].lower()
            try:
                validate_email(data["email"])
            except ValidationError:
                raise AccessError("validation_error")
    if list(Draft202012Validator(schema, format_checker=FormatChecker()).iter_errors(data)):
        raise AccessError("validation_error", 400, "Revisa los campos permitidos y sus valores.")
    return data


@lru_cache(maxsize=1)
def operation_schema(operation_id):
    for methods in contract()["paths"].values():
        for operation in methods.values():
            if operation.get("operationId") == operation_id:
                return operation
    raise RuntimeError("Operation missing from contract: " + operation_id)
