import {
  api as transport,
  type ApiClient,
  type Body,
} from "../../shared/api/accessClient";
import type { Profile, ProfilePatch } from "./model";
import type { components } from "../../contract";
class ProfileApi {
  constructor(private client: ApiClient) {}
  get = (signal?: AbortSignal) =>
    this.client.request<Profile>("/profile", "GET", undefined, signal);
  update = (body: ProfilePatch) =>
    this.client.request<Profile>("/profile", "PATCH", body);
  uploadPhoto = (photo: File) => {
    const body = new FormData();
    body.append("photo", photo);
    return this.client.request<Profile>("/profile/photo", "PUT", body);
  };
  deletePhoto = () => this.client.request("/profile/photo", "DELETE");
  revokeOwn = () => this.client.request("/auth/sessions/revoke-all", "POST");
  passwordChange = (body: Body<"changePassword">) =>
    this.client.request("/auth/password-change", "POST", body);
  sessions = (page: number, signal?: AbortSignal) =>
    this.client.request<components["schemas"]["OwnSessionsPage"]>(
      `/auth/sessions?page=${page}`,
      "GET",
      undefined,
      signal,
    );
  alias = (id: string, body: Body<"updateOwnSessionAlias">) =>
    this.client.request<components["schemas"]["OwnSession"]>(
      `/auth/sessions/${encodeURIComponent(id)}`,
      "PATCH",
      body,
    );
  revokeSelected = (body: Body<"revokeSelectedOwnSessions">) =>
    this.client.request<components["schemas"]["OwnSessionsRevokeResult"]>(
      "/auth/sessions/revoke-selected",
      "POST",
      body,
    );
  securityEvents = (page: number, signal?: AbortSignal) =>
    this.client.request<components["schemas"]["OwnSecurityEventsPage"]>(
      `/auth/security-events?page=${page}`,
      "GET",
      undefined,
      signal,
    );
}
export const profileApi = new ProfileApi(transport);
