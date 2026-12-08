import {
  api as transport,
  ApiError,
  type ApiClient,
  type Body,
  type User,
  type Page,
} from "../../shared/api/accessClient";
import type { UsersSummary } from "./model";
import type { components } from "../../contract";
function accountError(error: unknown): never {
  if (error instanceof ApiError && error.code === "last_administrator")
    error.message =
      "Debe conservarse al menos una cuenta con permisos de administración activos en el área.";
  throw error;
}
class AccountsApi {
  constructor(private client: ApiClient) {}
  invitationOptions = (signal?: AbortSignal) =>
    this.client.request<components["schemas"]["UserInvitationOptions"]>(
      "/users/invitation-options",
      "GET",
      undefined,
      signal,
    );
  summary = (query = "", signal?: AbortSignal) =>
    this.client.request<UsersSummary>(
      `/users/summary${query}`,
      "GET",
      undefined,
      signal,
    );
  users = (query = "", signal?: AbortSignal) =>
    this.client.request<Page<User>>(`/users${query}`, "GET", undefined, signal);
  user = (id: string, signal?: AbortSignal) =>
    this.client.request<User>(
      `/users/${encodeURIComponent(id)}`,
      "GET",
      undefined,
      signal,
    );
  createUser = (body: Body<"createUser">) =>
    this.client.request<User>("/users", "POST", body);
  updateUser = (id: string, body: Body<"updateUser">) =>
    this.client.request<User>(
      `/users/${encodeURIComponent(id)}`,
      "PATCH",
      body,
    );
  accessManagement = (id: string, signal?: AbortSignal, areaId?: string) =>
    this.client.request<components["schemas"]["AccessManagement"]>(
      `/users/${encodeURIComponent(id)}/access-management${areaId ? `?area_id=${encodeURIComponent(areaId)}` : ""}`,
      "GET",
      undefined,
      signal,
    );
  previewAccess = (id: string, body: Body<"previewUserAccessManagement">) =>
    this.client
      .request<components["schemas"]["AccessManagementPreview"]>(
        `/users/${encodeURIComponent(id)}/access-management/preview`,
        "POST",
        body,
      )
      .catch(accountError);
  confirmAccess = (id: string, body: Body<"confirmUserAccessManagement">) =>
    this.client
      .request<components["schemas"]["AccessManagementResult"]>(
        `/users/${encodeURIComponent(id)}/access-management/confirm`,
        "POST",
        body,
      )
      .catch(accountError);
  archive = (id: string, body: Body<"archiveUser">) =>
    this.client
      .request<User>(`/users/${encodeURIComponent(id)}/archive`, "POST", body)
      .catch(accountError);
  userAction = (
    id: string,
    action:
      | "deactivate"
      | "reactivate"
      | "sessions/revoke-all"
      | "invitations/resend",
    body: Body<"deactivateUser">,
  ) =>
    this.client
      .request<User | void>(
        `/users/${encodeURIComponent(id)}/${action}`,
        "POST",
        body,
      )
      .catch(accountError);
  teamAssignment = (id: string, signal?: AbortSignal) =>
    this.client.request<components["schemas"]["UserTeamAssignment"]>(
      `/users/${encodeURIComponent(id)}/team-assignment`,
      "GET",
      undefined,
      signal,
    );
  updateTeamAssignment = (id: string, body: Body<"updateUserTeamAssignment">) =>
    this.client
      .request<components["schemas"]["UserTeamAssignmentResult"]>(
        `/users/${encodeURIComponent(id)}/team-assignment`,
        "POST",
        body,
      )
      .catch(accountError);
  compareAccess = (
    beforeId: string,
    afterId: string,
    scopeId: string,
    signal?: AbortSignal,
  ) =>
    this.client.request<components["schemas"]["UserAccessComparison"]>(
      `/users/access-comparison?${new URLSearchParams({ before_id: beforeId, after_id: afterId, scope_id: scopeId })}`,
      "GET",
      undefined,
      signal,
    );
  previewSessionsBatch = (body: Body<"previewUserSessionsBatch">) =>
    this.client.request<components["schemas"]["UserSessionsBatchPreview"]>(
      "/users/batch/preview",
      "POST",
      body,
    );
  confirmSessionsBatch = (body: Body<"confirmUserSessionsBatch">) =>
    this.client.request<components["schemas"]["UserSessionsBatchResult"]>(
      "/users/batch/confirm",
      "POST",
      body,
    );
}
export const createAccountsApi = (client: ApiClient) => new AccountsApi(client);
export const accountsApi = createAccountsApi(transport);
