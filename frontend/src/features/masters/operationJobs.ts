import type { components, operations } from "../../contract";
import { api, ApiError } from "../../shared/api/accessClient";
import { abortableDelay, waitForVisible } from "../../shared/api/asyncControl";
import type { ProgressListener } from "../../shared/api/transfer";
type Job = components["schemas"]["OperationJob"];
type WithoutRequest<T> = T extends unknown ? Omit<T, "request_id"> : never;
type Input =
  WithoutRequest<components["schemas"]["CreateMasterJob"]> | FormData;
type Intent = { requestId: string; jobId?: string };
let generation = -1;
const intents = new Map<string, Intent>();
const files = new WeakMap<Blob, string>();
export const operationJobsApi = {
  list: (
    query: NonNullable<
      operations["listOwnOperationJobs"]["parameters"]["query"]
    >,
    signal?: AbortSignal,
  ) =>
    api.request<components["schemas"]["OwnOperationJobsPage"]>(
      `/jobs?${new URLSearchParams(
        Object.entries(query)
          .filter(([, value]) => value !== undefined)
          .map(([key, value]) => [key, String(value)]),
      )}`,
      "GET",
      undefined,
      signal,
    ),
  create: (
    masterId: string,
    body: components["schemas"]["CreateMasterJob"] | FormData,
    signal?: AbortSignal,
    progress?: ProgressListener,
  ) =>
    api.request<components["schemas"]["OperationJobResponse"]>(
      `/masters/${encodeURIComponent(masterId)}/jobs`,
      "POST",
      body,
      signal,
      progress,
    ),
  get: (id: string, signal?: AbortSignal) =>
    api.request<components["schemas"]["OperationJobResponse"]>(
      `/jobs/${encodeURIComponent(id)}`,
      "GET",
      undefined,
      signal,
    ),
  cancel: (id: string, signal?: AbortSignal) =>
    api.request<components["schemas"]["OperationJobResponse"]>(
      `/jobs/${encodeURIComponent(id)}/cancel`,
      "POST",
      {},
      signal,
    ),
};
function keyOf(masterId: string, input: Input) {
  if (!(input instanceof FormData)) return JSON.stringify([masterId, input]);
  return JSON.stringify([
    masterId,
    ...Array.from(input.entries()).map(([name, value]) => {
      if (typeof value === "string") return [name, value];
      let id = files.get(value);
      if (!id) {
        id = crypto.randomUUID();
        files.set(value, id);
      }
      return [name, id];
    }),
  ]);
}
function failure(job: Job) {
  const code = job.error?.code ?? "validation_error";
  const status = {
    conflict: 409,
    forbidden: 403,
    not_found: 404,
    service_unavailable: 503,
    validation_error: 400,
  }[code];
  const error = new ApiError(
    status,
    code === "forbidden" ? "permission_denied" : code,
  );
  if (job.status === "cancelled") error.message = "La operación se canceló.";
  return error;
}
export async function runMasterJob(
  masterId: string,
  input: Input,
  progress?: ProgressListener,
  callerSignal?: AbortSignal,
  creation?: {
    key: string;
    create: (
      requestId: string,
      signal: AbortSignal,
    ) => Promise<components["schemas"]["OperationJobResponse"]>;
  },
): Promise<Job> {
  const current = api.sessionGeneration();
  if (generation !== current) {
    intents.clear();
    generation = current;
    api.sessionSignal().addEventListener(
      "abort",
      () => {
        if (generation === current) {
          intents.clear();
          generation = -1;
        }
      },
      { once: true },
    );
  }
  const signal = AbortSignal.any([
    api.sessionSignal(),
    ...(callerSignal ? [callerSignal] : []),
  ]);
  const ensureCurrent = () => {
    signal.throwIfAborted();
    if (current !== api.sessionGeneration())
      throw new ApiError(403, "session_expired");
  };
  ensureCurrent();
  const key = keyOf(masterId, input) + (creation ? `:${creation.key}` : "");
  let intent = intents.get(key);
  if (!intent) {
    if (intents.size >= 100) throw new ApiError(429, "rate_limited");
    intent = { requestId: crypto.randomUUID() };
    intents.set(key, intent);
  }
  const body =
    input instanceof FormData
      ? new FormData()
      : { ...input, request_id: intent.requestId };
  if (input instanceof FormData && body instanceof FormData) {
    for (const [name, value] of input) body.append(name, value);
    body.set("request_id", intent.requestId);
  }
  const kind = input instanceof FormData ? input.get("kind") : input.kind;
  const started = Date.now();
  try {
    await waitForVisible(signal);
    ensureCurrent();
    let response = intent.jobId
      ? await operationJobsApi.get(intent.jobId, signal)
      : creation
        ? await creation.create(intent.requestId, signal)
        : await operationJobsApi.create(masterId, body, signal, progress);
    ensureCurrent();
    if (!response?.job?.id) throw new ApiError(503, "service_unavailable");
    intent.jobId = response.job.id;
    while (true) {
      ensureCurrent();
      const job = response.job;
      if (!job?.progress) throw new ApiError(503, "service_unavailable");
      if (job.id !== intent.jobId || job.kind !== kind)
        throw new ApiError(400, "validation_error");
      try {
        progress?.({
          phase: "processing",
          loaded: job.progress.completed,
          total: job.progress.total,
        });
      } catch {
        /* An observer cannot change a committed operation. */
      }
      if (job.status === "failed" || job.status === "cancelled") {
        if (intents.get(key) === intent) intents.delete(key);
        throw failure(job);
      }
      if (job.status === "succeeded") {
        if (!job.result) throw new ApiError(503, "service_unavailable");
        return job;
      }
      if (!["queued", "running"].includes(job.status))
        throw new ApiError(400, "validation_error");
      await abortableDelay(2_000, signal);
      await waitForVisible(signal);
      ensureCurrent();
      if (Date.now() - started > 600_000)
        throw new ApiError(503, "service_unavailable");
      response = await operationJobsApi.get(job.id, signal);
    }
  } catch (error) {
    if (
      intents.get(key) === intent &&
      error instanceof ApiError &&
      [400, 403, 404, 409, 413].includes(error.status)
    )
      intents.delete(key);
    throw error;
  }
}
export function completeMasterJob(job: Job) {
  for (const [key, intent] of intents)
    if (intent.jobId === job.id) intents.delete(key);
}
export async function exportMasterJob(
  masterId: string,
  context: components["schemas"]["OperationJobExportContext"],
  progress?: ProgressListener,
  callerSignal?: AbortSignal,
) {
  const signal = AbortSignal.any([
    api.sessionSignal(),
    ...(callerSignal ? [callerSignal] : []),
  ]);
  const job = await runMasterJob(
    masterId,
    { kind: "export", context, format: "xlsx" },
    progress,
    signal,
  );
  return downloadJobResult(job, progress, signal);
}
async function downloadJobResult(
  job: Job,
  progress?: ProgressListener,
  signal: AbortSignal = api.sessionSignal(),
) {
  const result = job.result;
  if (!result || !("download_url" in result))
    throw new ApiError(503, "service_unavailable");
  const origin =
    typeof location === "undefined" ? "http://localhost" : location.origin;
  let url: URL;
  try {
    url = new URL(result.download_url, origin);
  } catch {
    throw new ApiError(400, "validation_error");
  }
  const path = `/jobs/${encodeURIComponent(job.id)}/download`;
  if (
    url.origin !== origin ||
    ![path, `/api/v1${path}`].includes(url.pathname) ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    throw new ApiError(400, "validation_error");
  const expires = Date.parse(result.expires_at);
  if (!Number.isFinite(expires) || expires <= Date.now()) {
    completeMasterJob(job);
    throw new ApiError(409, "conflict");
  }
  const blob = await api.download(path, signal, progress);
  signal.throwIfAborted();
  completeMasterJob(job);
  return blob;
}
export async function downloadOperationJob(
  id: string,
  progress?: ProgressListener,
  callerSignal?: AbortSignal,
) {
  const signal = AbortSignal.any([
    api.sessionSignal(),
    ...(callerSignal ? [callerSignal] : []),
  ]);
  const { job } = await operationJobsApi.get(id, signal);
  if (job.id !== id || job.status !== "succeeded")
    throw new ApiError(409, "conflict");
  return downloadJobResult(job, progress, signal);
}
export async function exportImportDiagnostics(
  masterId: string,
  draftId: string,
  importId: string,
  revision: number,
  draftRevision: number,
  progress?: ProgressListener,
  signal?: AbortSignal,
) {
  const context = {
    kind: "import" as const,
    draft_id: draftId,
    import_id: importId,
    expected_revision: revision,
    expected_draft_revision: draftRevision,
  };
  const job = await runMasterJob(
    masterId,
    { kind: "export", context, format: "xlsx" },
    progress,
    signal,
    {
      key: "diagnostics",
      create: (request_id, requestSignal) =>
        api.request<components["schemas"]["OperationJobResponse"]>(
          `/masters/${encodeURIComponent(masterId)}/drafts/${encodeURIComponent(draftId)}/imports/${encodeURIComponent(importId)}/diagnostics/report-jobs`,
          "POST",
          {
            request_id,
            expected_revision: revision,
            expected_draft_revision: draftRevision,
          },
          requestSignal,
        ),
    },
  );
  return downloadJobResult(
    job,
    progress,
    AbortSignal.any([api.sessionSignal(), ...(signal ? [signal] : [])]),
  );
}
