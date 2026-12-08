import type { components, operations } from "../../contract";
import { api, type Body } from "../../shared/api/accessClient";
type Query = NonNullable<
  operations["listAdministrativeAccessRequests"]["parameters"]["query"]
>;
const path = (id: string) => `/users/access-requests/${encodeURIComponent(id)}`;
export const accessRequestsApi = {
  options: (signal?: AbortSignal) =>
    api.request<components["schemas"]["AdministrativeAccessRequestOptions"]>(
      "/users/access-request-options",
      "GET",
      undefined,
      signal,
    ),
  list: (query: Query, signal?: AbortSignal) =>
    api.request<components["schemas"]["AccessRequestPage"]>(
      `/users/access-requests?${new URLSearchParams(
        Object.entries(query)
          .filter(([, value]) => value !== undefined)
          .map(([key, value]) => [key, String(value)]),
      )}`,
      "GET",
      undefined,
      signal,
    ),
  get: (id: string, signal?: AbortSignal) =>
    api.request<components["schemas"]["AdministrativeAccessRequest"]>(
      path(id),
      "GET",
      undefined,
      signal,
    ),
  approve: (
    id: string,
    body: Body<"approveAccessRequest">,
    signal?: AbortSignal,
  ) =>
    api.request<components["schemas"]["AccessRequestDecisionResult"]>(
      `${path(id)}/approve`,
      "POST",
      body,
      signal,
    ),
  reject: (
    id: string,
    body: Body<"rejectAccessRequest">,
    signal?: AbortSignal,
  ) =>
    api.request<components["schemas"]["AccessRequestDecisionResult"]>(
      `${path(id)}/reject`,
      "POST",
      body,
      signal,
    ),
};
