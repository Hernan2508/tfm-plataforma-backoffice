from django.urls import path

from access.api import endpoint

urlpatterns = [
    path("notifications/changes", endpoint({"get": "getNotificationChanges"})),
    path("notifications/events", endpoint({"get": "streamNotificationEvents"})),
    path(
        "notifications/preferences",
        endpoint({"get": "getNotificationPreferences", "patch": "updateNotificationPreferences"}),
    ),
    path("notifications/groups", endpoint({"get": "listNotificationGroups"})),
    path("notifications", endpoint({"get": "listNotifications"})),
    path("notifications/read-all", endpoint({"post": "markAllNotificationsRead"})),
    path(
        "notifications/<uuid:notification_id>",
        endpoint({"patch": "markNotificationRead"}, resource_argument="notification_id"),
    ),
]
