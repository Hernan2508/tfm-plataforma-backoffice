import {
  api as transport,
  type ApiClient,
  type Master,
} from "../../shared/api/accessClient";
class CatalogApi {
  constructor(private client: ApiClient) {}
  masters = (signal?: AbortSignal) =>
    this.client.request<{ results: Master[] }>(
      "/masters",
      "GET",
      undefined,
      signal,
    );
}
export const createCatalogApi = (client: ApiClient) => new CatalogApi(client);
export const catalogApi = createCatalogApi(transport);
