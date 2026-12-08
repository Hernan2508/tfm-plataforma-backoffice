"""Explicit INC-001 routes checked against the OpenAPI contract."""

from django.urls import path

from .api import endpoint

urlpatterns = [
    path("auth/access-request-options", endpoint({"get": "getPublicAccessRequestOptions"})),
    path("auth/access-requests", endpoint({"post": "submitAccessRequest"})),
    path("auth/access-requests/resend", endpoint({"post": "resendAccessRequestVerification"})),
    path("auth/access-requests/confirm", endpoint({"post": "confirmAccessRequestEmail"})),
    path(
        "users/access-request-options", endpoint({"get": "getAdministrativeAccessRequestOptions"})
    ),
    path("users/access-requests", endpoint({"get": "listAdministrativeAccessRequests"})),
    path("users/access-requests/<uuid:id>", endpoint({"get": "getAdministrativeAccessRequest"})),
    path("users/access-requests/<uuid:id>/approve", endpoint({"post": "approveAccessRequest"})),
    path("users/access-requests/<uuid:id>/reject", endpoint({"post": "rejectAccessRequest"})),
    path("users/invitation-options", endpoint({"get": "getUserInvitationOptions"})),
    path("profile/work-context", endpoint({"get": "getProfileWorkContext"})),
    path("auth/sessions", endpoint({"get": "listOwnSessions"})),
    path(
        "auth/sessions/<uuid:session_id>",
        endpoint({"patch": "updateOwnSessionAlias"}, resource_argument="session_id"),
    ),
    path("auth/sessions/revoke-selected", endpoint({"post": "revokeSelectedOwnSessions"})),
    path("auth/security-events", endpoint({"get": "listOwnSecurityEvents"})),
    path("users/access-comparison", endpoint({"get": "compareUserAccess"})),
    path("users/batch/preview", endpoint({"post": "previewUserSessionsBatch"})),
    path("users/batch/confirm", endpoint({"post": "confirmUserSessionsBatch"})),
    path("auth/csrf", endpoint({"get": "csrf"})),
    path("auth/login", endpoint({"post": "login"})),
    path("auth/logout", endpoint({"post": "logout"})),
    path("auth/me", endpoint({"get": "me"})),
    path("auth/activity", endpoint({"post": "activity"})),
    path("auth/sessions/revoke-all", endpoint({"post": "revokeOwnSessions"})),
    path("auth/password-reset/request", endpoint({"post": "requestReset"})),
    path("auth/password-reset/confirm", endpoint({"post": "confirmReset"})),
    path("auth/invitations/accept", endpoint({"post": "acceptInvitation"})),
    path("auth/password-change", endpoint({"post": "changePassword"})),
    path("profile", endpoint({"get": "getProfile", "patch": "updateProfile"})),
    path("profile/photo", endpoint({"put": "uploadProfilePhoto", "delete": "deleteProfilePhoto"})),
    path("users", endpoint({"get": "listUsers", "post": "createUser"})),
    path("users/summary", endpoint({"get": "summarizeUsers"})),
    path("users/<uuid:id>/photo", endpoint({"get": "getUserPhoto"})),
    path("users/<uuid:id>", endpoint({"get": "getUser", "patch": "updateUser"})),
    path("users/<uuid:id>/access-management", endpoint({"get": "getUserAccessManagement"})),
    path(
        "users/<uuid:id>/team-assignment",
        endpoint({"get": "getUserTeamAssignment", "post": "updateUserTeamAssignment"}),
    ),
    path(
        "users/<uuid:id>/access-management/preview",
        endpoint({"post": "previewUserAccessManagement"}),
    ),
    path(
        "users/<uuid:id>/access-management/confirm",
        endpoint({"post": "confirmUserAccessManagement"}),
    ),
    path("users/<uuid:id>/archive", endpoint({"post": "archiveUser"})),
    path("users/<uuid:id>/deactivate", endpoint({"post": "deactivateUser"})),
    path("users/<uuid:id>/reactivate", endpoint({"post": "reactivateUser"})),
    path("users/<uuid:id>/sessions/revoke-all", endpoint({"post": "revokeUserSessions"})),
    path("users/<uuid:id>/invitations/resend", endpoint({"post": "resendInvitation"})),
    path("capability-grants", endpoint({"get": "listGrants", "post": "grantCapability"})),
    path("capability-grants/<uuid:id>/revoke", endpoint({"post": "revokeCapability"})),
    path("masters", endpoint({"get": "listMasters"})),
    path("access-events", endpoint({"get": "listAccessEvents"})),
    path("access-events/summary", endpoint({"get": "summarizeAccessEvents"})),
]
