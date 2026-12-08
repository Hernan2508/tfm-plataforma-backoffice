import { api, type Body } from "../../shared/api/accessClient";
import type { components, operations } from "../../contract";
export type NotificationItem = components["schemas"]["Notification"];
export type NotificationsPage = components["schemas"]["NotificationsPage"];
export type NotificationReadStatus = NonNullable<
  NonNullable<
    operations["listNotifications"]["parameters"]["query"]
  >["read_status"]
>;
export const notificationsApi = {
  preferences: (signal?: AbortSignal) =>
    api.request<components["schemas"]["NotificationPreferences"]>(
      "/notifications/preferences",
      "GET",
      undefined,
      signal,
    ),
  savePreferences: (
    body: Body<"updateNotificationPreferences">,
    signal?: AbortSignal,
  ) =>
    api.request<components["schemas"]["NotificationPreferences"]>(
      "/notifications/preferences",
      "PATCH",
      body,
      signal,
    ),
  groups: (
    page: number,
    readStatus: NotificationReadStatus,
    signal?: AbortSignal,
  ) =>
    api.request<components["schemas"]["NotificationGroupsPage"]>(
      `/notifications/groups?${new URLSearchParams({ page: String(page), read_status: readStatus })}`,
      "GET",
      undefined,
      signal,
    ),
  changes: (cursor?: string, signal?: AbortSignal) =>
    api.request<components["schemas"]["NotificationChanges"]>(
      `/notifications/changes${cursor ? `?${new URLSearchParams({ cursor })}` : ""}`,
      "GET",
      undefined,
      signal,
    ),
  events: (cursor: string | undefined, signal: AbortSignal) =>
    api.stream(
      `/notifications/events${cursor ? `?${new URLSearchParams({ cursor })}` : ""}`,
      signal,
    ),
  list: (
    page = 1,
    signal?: AbortSignal,
    readStatus: NotificationReadStatus = "all",
  ) =>
    api.request<NotificationsPage>(
      `/notifications?page=${page}&read_status=${readStatus}`,
      "GET",
      undefined,
      signal,
    ),
  read: (id: string, body: Body<"markNotificationRead"> = { is_read: true }) =>
    api.request<components["schemas"]["NotificationReadResult"]>(
      `/notifications/${encodeURIComponent(id)}`,
      "PATCH",
      body,
    ),
  readAll: () =>
    api.request<components["schemas"]["NotificationsReadAllResult"]>(
      "/notifications/read-all",
      "POST",
      {},
    ),
};
