"""HTTP adapters for INC-001. Transactions live in application services."""

import logging
from collections.abc import Callable
from dataclasses import dataclass

from django.core.exceptions import ValidationError
from django.db import DatabaseError, IntegrityError
from django.http import HttpRequest, HttpResponse, JsonResponse
from django.http.response import HttpResponseBase
from django.middleware.csrf import get_token
from django.views.decorators.csrf import csrf_protect

from maestras import api as master_api
from maestras import increment_api
from maestras.csv_preparation_api import parse_upload as parse_csv_preparation
from maestras.public import enrich_catalog
from maestras.write_api import parse_import_upload
from notifications import api as notification_api
from operations import api as operations_api
from workloads import api as workloads_api
from workloads import batch_api as workload_batch_api

from . import (
    access_management_api,
    access_request_api,
    account_services,
    activity_api,
    capability_services,
    configuration_detail_api,
    password_services,
    profile_api,
    queries,
    session_services,
    team_api,
)
from .audit import event
from .contracts import contract, operation_schema, validate_input
from .errors import AccessError, error_response
from .http_helpers import (
    archived_filter,
    operation_context,
    page,
    query_filters,
    request_audit_context,
)
from .invitation_queries import invitation_options
from .mail import deliver
from .photo_uploads import parse_photo_upload
from .rate_limits import limit
from .representations import GrantSerializer, UserSerializer, me
from .session_services import authenticated
from .tokens import password_policy

# Compatibility entrypoints used by backend and independent QA tests.
__all__ = ["contract", "deliver", "dispatch", "endpoint", "limit"]


# Session and password HTTP handlers.


def csrf(request, data, resource_id):
    return {"csrf_token": get_token(request), "password_policy": password_policy()}, 200


def login(request, data, resource_id):
    limit(request, "login")
    account = session_services.login_account(request, data)
    if account is None:
        return {
            "code": "authentication_failed",
            "message": "Credenciales no válidas.",
            "correlation_id": str(request.correlation_id),
        }, 403
    return me(request), 200


def logout(request, data, resource_id):
    session_services.logout_current(request)
    return None, 204


def profile(request, data, resource_id):
    return me(request), 200


def activity(request, data, resource_id):
    session_services.record_activity(request)
    return None, 204


def revoke_own_sessions(request, data, resource_id):
    session_services.revoke_own_sessions(request)
    return None, 204


def request_reset(request, data, resource_id):
    limit(request, "reset_request", data["email"].strip().lower())
    password_services.request_recovery(request_audit_context(request), data)
    return {
        "message": "Si la cuenta puede recuperar acceso, recibirá instrucciones por correo."
    }, 202


def confirm_reset(request, data, resource_id):
    limit(request, "token_confirm")
    password_services.confirm_link(request_audit_context(request), data, "reset", delivery=deliver)
    return None, 204


def accept_invitation(request, data, resource_id):
    limit(request, "token_confirm")
    password_services.confirm_link(
        request_audit_context(request), data, "invitation", delivery=deliver
    )
    return None, 204


def change_password(request, data, resource_id):
    password_services.change_password(operation_context(request), data, delivery=deliver)
    request.session.flush()
    return None, 204


# Account administration HTTP handlers.


def list_users(request, data, resource_id):
    accounts = queries.list_accounts(
        operation_context(request),
        search=request.GET.get("search", ""),
        archived=archived_filter(request),
        **query_filters(request, ["scope_id", "status"]),
    )
    return page(request, accounts, UserSerializer, serializer_context={"actor": request.user}), 200


def summarize_users(request, data, resource_id):
    return queries.accounts_summary(
        operation_context(request),
        search=request.GET.get("search", ""),
        archived=archived_filter(request),
        **query_filters(request, ["scope_id"]),
    ), 200


def get_invitation_options(request, data, resource_id):
    if request.GET:
        raise AccessError("validation_error", 400)
    return invitation_options(operation_context(request)), 200


def create_user(request, data, resource_id):
    request_id = request.headers.get("Idempotency-Key")
    if request_id is not None:
        from .validation import identifier

        request_id = identifier(request_id)
    account = account_services.create_account(
        operation_context(request), **data, delivery=deliver, request_id=request_id
    )
    return UserSerializer(account, context={"actor": request.user}).data, 201


def get_user(request, data, resource_id):
    account = queries.get_account(operation_context(request), resource_id, "accounts.read")
    request.audit_account = account
    return UserSerializer(account, context={"actor": request.user}).data, 200


def update_user(request, data, resource_id):
    account = account_services.update_account(operation_context(request), resource_id, **data)
    return UserSerializer(account, context={"actor": request.user}).data, 200


def deactivate_user(request, data, resource_id):
    account = account_services.deactivate_account(
        operation_context(request), resource_id, data["reason"]
    )
    return UserSerializer(account, context={"actor": request.user}).data, 200


def reactivate_user(request, data, resource_id):
    account = account_services.reactivate_account(
        operation_context(request), resource_id, data["reason"], delivery=deliver
    )
    return UserSerializer(account, context={"actor": request.user}).data, 200


def revoke_user_sessions(request, data, resource_id):
    account_services.revoke_account_sessions(
        operation_context(request), resource_id, data["reason"]
    )
    return None, 204


def resend_invitation(request, data, resource_id):
    context = operation_context(request)
    target = queries.get_account(context, resource_id, "accounts.create")
    request.audit_account = target
    limit(request, "invitation_resend", target.email)
    account = account_services.resend_invitation(
        context, resource_id, data["reason"], delivery=deliver
    )
    return UserSerializer(account, context={"actor": request.user}).data, 200


# Capability, synthetic catalog and audit HTTP handlers.


def list_grants(request, data, resource_id):
    grants = queries.list_grants(
        operation_context(request), **query_filters(request, ["scope_id", "user_id", "resource_id"])
    )
    return page(request, grants, GrantSerializer), 200


def grant_capability(request, data, resource_id):
    grant = capability_services.grant_capability(operation_context(request), **data)
    return GrantSerializer(grant).data, 201


def revoke_capability(request, data, resource_id):
    capability_services.revoke_capability(
        operation_context(request), resource_id, data.get("reason")
    )
    return None, 204


def list_masters(request, data, resource_id):
    return {
        "results": enrich_catalog(
            queries.list_masters(operation_context(request)), actor_id=request.user.pk
        )
    }, 200


@dataclass(frozen=True)
class Operation:
    handler: Callable[[HttpRequest, dict, object], tuple[dict | HttpResponseBase | None, int]]
    authenticated: bool = True
    multipart_photo: bool = False


OPERATIONS = {
    "getUserTeamAssignment": Operation(team_api.get_assignment),
    "updateUserTeamAssignment": Operation(team_api.update_assignment),
    "getUserAccessManagement": Operation(access_management_api.get_management),
    "previewUserAccessManagement": Operation(access_management_api.preview_management),
    "confirmUserAccessManagement": Operation(access_management_api.confirm_management),
    "archiveUser": Operation(access_management_api.archive),
    "csrf": Operation(csrf, authenticated=False),
    "login": Operation(login, authenticated=False),
    "logout": Operation(logout, authenticated=False),
    "me": Operation(profile),
    "activity": Operation(activity),
    "revokeOwnSessions": Operation(revoke_own_sessions),
    "requestReset": Operation(request_reset, authenticated=False),
    "confirmReset": Operation(confirm_reset, authenticated=False),
    "acceptInvitation": Operation(accept_invitation, authenticated=False),
    "changePassword": Operation(change_password),
    "listUsers": Operation(list_users),
    "summarizeUsers": Operation(summarize_users),
    "createUser": Operation(create_user),
    "getUserInvitationOptions": Operation(get_invitation_options),
    "getUser": Operation(get_user),
    "updateUser": Operation(update_user),
    "deactivateUser": Operation(deactivate_user),
    "reactivateUser": Operation(reactivate_user),
    "revokeUserSessions": Operation(revoke_user_sessions),
    "resendInvitation": Operation(resend_invitation),
    "listGrants": Operation(list_grants),
    "grantCapability": Operation(grant_capability),
    "revokeCapability": Operation(revoke_capability),
    "listMasters": Operation(list_masters),
    "listAccessEvents": Operation(activity_api.list_activity),
    "summarizeAccessEvents": Operation(activity_api.summarize_activity),
    "getProfile": Operation(profile_api.get_profile),
    "updateProfile": Operation(profile_api.update_profile),
    "uploadProfilePhoto": Operation(profile_api.upload_photo, multipart_photo=True),
    "deleteProfilePhoto": Operation(profile_api.delete_photo),
    "getUserPhoto": Operation(profile_api.get_photo),
    "getNotificationChanges": Operation(notification_api.changes),
    "streamNotificationEvents": Operation(notification_api.events),
    "getNotificationPreferences": Operation(notification_api.preferences),
    "updateNotificationPreferences": Operation(notification_api.preferences),
    "listNotificationGroups": Operation(notification_api.groups),
    "listNotifications": Operation(notification_api.list_notifications),
    "uploadPretemporal": Operation(workloads_api.upload),
    "listPretemporalLoads": Operation(workloads_api.listing),
    "listPretemporalRows": Operation(workloads_api.rows),
    "markNotificationRead": Operation(notification_api.mark_notification_read),
    "markAllNotificationsRead": Operation(notification_api.mark_all_notifications_read),
}
OPERATIONS.update(
    {
        "createMasterJob": Operation(operations_api.create),
        "listOwnOperationJobs": Operation(operations_api.listing),
        "previewMasterConflicts": Operation(increment_api.conflicts),
        "listMasterImportDiagnostics": Operation(increment_api.diagnostics),
        "createMasterImportDiagnosticsReportJob": Operation(operations_api.diagnostics_report),
        "getOperationJob": Operation(operations_api.detail),
        "cancelOperationJob": Operation(operations_api.cancel),
        "downloadOperationJob": Operation(operations_api.download),
        "getReadiness": Operation(operations_api.readiness, authenticated=False),
    }
)
OPERATIONS.update({name: Operation(handler) for name, handler in master_api.HANDLERS.items()})
OPERATIONS.update(
    {name: Operation(handler) for name, handler in workload_batch_api.HANDLERS.items()}
)
OPERATIONS.update(
    {
        name: Operation(handler)
        for name, handler in {
            "getProfileWorkContext": configuration_detail_api.work_context,
            "listOwnSessions": configuration_detail_api.list_sessions,
            "updateOwnSessionAlias": configuration_detail_api.rename_session,
            "revokeSelectedOwnSessions": configuration_detail_api.revoke_selected,
            "listOwnSecurityEvents": configuration_detail_api.security_events,
            "compareUserAccess": configuration_detail_api.comparison,
            "previewUserSessionsBatch": configuration_detail_api.preview_batch,
            "confirmUserSessionsBatch": configuration_detail_api.confirm_batch,
        }.items()
    }
)


OPERATIONS.update(
    {
        name: Operation(handler, authenticated=False)
        for name, handler in access_request_api.PUBLIC_HANDLERS.items()
    }
)
OPERATIONS.update(
    {name: Operation(handler) for name, handler in access_request_api.ADMIN_HANDLERS.items()}
)


def dispatch(request, operation, id=None):
    """Stable QA injection point; select a handler without business branches."""
    binding = OPERATIONS[operation["operationId"]]
    if operation["operationId"] == "uploadPretemporal":
        authenticated(request)
        return binding.handler(request, workloads_api.parse_upload(request), id)
    if operation["operationId"] in {"prepareMasterCsvImport", "registerMasterCsvSource"}:
        authenticated(request)
        if request.content_type != "multipart/form-data":
            raise AccessError("validation_error", 400, "Selecciona un archivo CSV.")
        return binding.handler(
            request,
            parse_csv_preparation(
                request, registration=operation["operationId"] == "registerMasterCsvSource"
            ),
            id,
        )
    if (
        operation["operationId"] == "createMasterJob"
        and request.content_type == "multipart/form-data"
    ):
        authenticated(request)
        return binding.handler(request, operations_api.parse_upload(request), id)
    if (
        operation["operationId"] == "createMasterImport"
        and request.content_type == "multipart/form-data"
    ):
        authenticated(request)
        return binding.handler(request, parse_import_upload(request), id)
    if binding.multipart_photo:
        # Reject anonymous/stale sessions before accepting or decoding upload bytes.
        authenticated(request)
        return binding.handler(request, parse_photo_upload(request), id)
    data = validate_input(request, operation) if request.method != "GET" else {}
    if binding.authenticated:
        authenticated(request)
    return binding.handler(request, data, id)


def endpoint(methods, *, resource_argument="id"):
    """Bind declared methods; OpenAPI validates input without generating routes."""

    @csrf_protect
    def view(request, **route_parameters):
        id = route_parameters.get(resource_argument)
        operation_id = methods.get(request.method.lower())
        if operation_id is None:
            return error_response(request, AccessError("not_found", 405))
        try:
            operation = operation_schema(operation_id)
            body, status = dispatch(request, operation, id)
            return (
                HttpResponse(status=status)
                if body is None
                else (
                    body
                    if isinstance(body, HttpResponseBase)
                    else JsonResponse(body, status=status)
                )
            )
        except AccessError as exc:
            try:
                if not exc.audit_recorded and operation_id != "previewUserAccessManagement":
                    event(
                        request_audit_context(request),
                        operation_id,
                        account=getattr(request, "audit_account", None),
                        outcome=exc.code,
                        account_id=exc.account_id,
                        scope_id=exc.scope_id,
                    )
            except DatabaseError:
                return error_response(
                    request, AccessError("service_unavailable", 503, "Persistencia no disponible.")
                )
            return error_response(request, exc)
        except IntegrityError:
            return error_response(
                request, AccessError("conflict", 409, "Conflicto de estado o unicidad.")
            )
        except DatabaseError:
            return error_response(
                request, AccessError("service_unavailable", 503, "Persistencia no disponible.")
            )
        except ValidationError:
            return error_response(request, AccessError("validation_error"))
        except Exception as exc:
            logging.getLogger("access").error(
                "backend_failure correlation=%s type=%s", request.correlation_id, type(exc).__name__
            )
            return error_response(
                request,
                AccessError("service_unavailable", 503, "No se pudo completar la operación."),
            )

    view.access_operations = methods
    return view
