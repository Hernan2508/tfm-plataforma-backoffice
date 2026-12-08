import {
  api as transport,
  type ApiClient,
  type Page,
  type AuditEvent,
} from "../../shared/api/accessClient";
import type { ActivitySummary } from "./model";
class AuditApi {
  constructor(private client: ApiClient) {}
  summary = (query = "", signal?: AbortSignal) =>
    this.client.request<ActivitySummary>(
      `/access-events/summary${query}`,
      "GET",
      undefined,
      signal,
    );
  events = (query = "", signal?: AbortSignal) =>
    this.client.request<Page<AuditEvent>>(
      `/access-events${query}`,
      "GET",
      undefined,
      signal,
    );
}
export const createAuditApi = (client: ApiClient) => new AuditApi(client);
export const auditApi = createAuditApi(transport);
