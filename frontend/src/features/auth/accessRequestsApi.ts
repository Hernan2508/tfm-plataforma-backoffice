import type { components } from "../../contract";
import { api, type Body } from "../../shared/api/accessClient";
export const publicAccessRequestsApi = {
  options: (signal?: AbortSignal) =>
    api.request<components["schemas"]["PublicAccessRequestOptions"]>(
      "/auth/access-request-options",
      "GET",
      undefined,
      signal,
    ),
  submit: (body: Body<"submitAccessRequest">) =>
    api.request<components["schemas"]["AcceptedPublicAccessRequest"]>(
      "/auth/access-requests",
      "POST",
      body,
    ),
  resend: (body: Body<"resendAccessRequestVerification">) =>
    api.request<components["schemas"]["AcceptedPublicAccessRequest"]>(
      "/auth/access-requests/resend",
      "POST",
      body,
    ),
  confirm: (body: Body<"confirmAccessRequestEmail">) =>
    api.request<void>("/auth/access-requests/confirm", "POST", body),
};
