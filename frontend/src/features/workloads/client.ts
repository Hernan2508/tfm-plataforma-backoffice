import type { components } from "../../contract";
import { api, ApiError } from "../../shared/api/accessClient";
import type { ProgressListener } from "../../shared/api/transfer";

export type Load = components["schemas"]["PretemporalLoad"];
export type LoadPage = components["schemas"]["PretemporalLoads"];
export type RowPage = components["schemas"]["PretemporalRows"];
export type UploadResult = components["schemas"]["PretemporalUpload"];
export type Category = "recepcionados" | "pendientes" | "otros";
export type Classification = components["schemas"]["WorkloadClassification"];
export type Batch = components["schemas"]["WorkloadBatch"];
export type Batches = components["schemas"]["WorkloadBatches"];
export type BatchRequest = components["schemas"]["WorkloadBatchRequest"];
export type BatchGeneration = components["schemas"]["WorkloadBatchGeneration"];
const base = "/workloads/pretemporal";
export const loads = (page: number, signal: AbortSignal) =>
  api.request<LoadPage>(`${base}?page=${page}`, "GET", undefined, signal);
export const rows = (
  id: string,
  category: Category,
  ticket: string,
  page: number,
  signal: AbortSignal,
) =>
  api.request<RowPage>(
    `${base}/${encodeURIComponent(id)}/rows?${new URLSearchParams({ category, ticket, page: String(page) })}`,
    "GET",
    undefined,
    signal,
  );
export function upload(
  file: File,
  signal: AbortSignal,
  progress: ProgressListener,
) {
  const body = new FormData();
  body.append("file", file);
  return api.request<UploadResult>(base, "POST", body, signal, progress);
}
export const classify = (id: string, signal: AbortSignal) =>
  api.request<Classification>(
    `${base}/${encodeURIComponent(id)}/classification`,
    "GET",
    undefined,
    signal,
  );
export const generate = (body: BatchRequest, signal: AbortSignal) =>
  api.request<BatchGeneration>("/workloads/batches", "POST", body, signal);
export const batches = (page: number, signal: AbortSignal) =>
  api.request<Batches>(
    `/workloads/batches?page=${page}`,
    "GET",
    undefined,
    signal,
  );
export const batch = (id: string, signal: AbortSignal) =>
  api.request<Batch>(
    `/workloads/batches/${encodeURIComponent(id)}`,
    "GET",
    undefined,
    signal,
  );
export const downloadBatch = (
  id: string,
  group: string | undefined,
  signal: AbortSignal,
) =>
  api.download(
    `/workloads/batches/${encodeURIComponent(id)}/download${group ? `?${new URLSearchParams({ group })}` : ""}`,
    signal,
    undefined,
    group ? "text/csv" : "application/zip",
  );
export const failureMessage = (error: unknown) =>
  error instanceof ApiError
    ? (error.status === 400 || error.status === 409) && error.serverMessage
      ? error.serverMessage
      : error.message
    : "No se pudo completar la operación. Vuelve a intentarlo.";
