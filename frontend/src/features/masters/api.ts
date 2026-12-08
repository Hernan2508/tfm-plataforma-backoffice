import { api, type Body } from "../../shared/api/accessClient";
import type { components, operations } from "../../contract";
import type { ColumnFilters } from "./MasterColumnFilters";
import type { ProgressListener } from "../../shared/api/transfer";
import { validateMasterQuery } from "./queryLimits";
import {
  runMasterJob,
  completeMasterJob,
  exportMasterJob,
} from "./operationJobs";
import { ApiError } from "../../shared/api/accessClient";
import type {
  Draft,
  Version,
  ImportPreview,
  MasterDetail,
  PeriodTree,
  SourceTree,
  Responsibility,
} from "./model";
const base = (id: string) => `/masters/${encodeURIComponent(id)}`;
async function readQuery<T>(path: string, body: object, signal?: AbortSignal) {
  validateMasterQuery(body);
  return api.request<T>(path, "POST", body, signal);
}
const draft = (id: string, draftId: string) =>
  `${base(id)}/drafts/${encodeURIComponent(draftId)}`;
const preview = (id: string, draftId: string, importId: string) =>
  `${draft(id, draftId)}/imports/${encodeURIComponent(importId)}`;
const download = (path: string, onProgress?: ProgressListener) =>
  onProgress ? api.download(path, undefined, onProgress) : api.download(path);
const query = (page: number, q = "", issue?: string, filters?: ColumnFilters) =>
  "?" +
  new URLSearchParams({
    page: String(page),
    page_size: "50",
    ...(q ? { q } : {}),
    ...(issue ? { issue } : {}),
    ...(filters && Object.keys(filters).length
      ? { column_filters: JSON.stringify(filters) }
      : {}),
  });
export const mastersApi = {
  registerCsvSource: (
    masterId: string,
    body: FormData,
    onProgress?: ProgressListener,
    signal?: AbortSignal,
  ) =>
    api.request<components["schemas"]["MasterCsvSourceRegistrationResult"]>(
      `${base(masterId)}/csv-sources`,
      "POST",
      body,
      signal,
      onProgress,
    ),
  downloadCsvTemplate: (masterId: string, signal?: AbortSignal) =>
    api.download(
      `${base(masterId)}/template.csv`,
      signal,
      undefined,
      "text/csv",
    ),
  archiveEntry: (
    masterId: string,
    kind: "source" | "version",
    entryId: string,
    revision: number,
    reason: string,
  ) =>
    api.request(
      `${base(masterId)}/${kind}s/${encodeURIComponent(entryId)}/archive`,
      "POST",
      {
        confirmation: "ELIMINAR",
        expected_revision: revision,
        reason,
      } satisfies Body<"archiveMasterSource"> & Body<"archiveMasterVersion">,
    ),
  discardDraft: (masterId: string, draftId: string, revision: number) =>
    api.request(`/masters/${masterId}/drafts/${draftId}/discard`, "POST", {
      confirmation: "DESCARTAR",
      expected_revision: revision,
    } satisfies Body<"discardMasterDraft">),
  discardImport: (
    masterId: string,
    draftId: string,
    importId: string,
    revision: number,
    draftRevision: number,
  ) =>
    api.request(
      `/masters/${masterId}/drafts/${draftId}/imports/${importId}/discard`,
      "POST",
      {
        confirmation: "DESCARTAR",
        expected_revision: revision,
        expected_draft_revision: draftRevision,
      } satisfies Body<"discardMasterImport">,
    ),
  previewConflicts: async (
    id: string,
    body: components["schemas"]["MasterConflictPreviewRequest"],
    signal?: AbortSignal,
  ) => {
    if (
      body.changes.length > 500 ||
      new TextEncoder().encode(JSON.stringify(body)).byteLength >
        2 * 1024 * 1024
    )
      throw new ApiError(413, "validation_error");
    const result = await api.request<
      components["schemas"]["MasterConflictPreview"]
    >(`${base(id)}/conflicts/preview`, "POST", body, signal);
    if (
      new TextEncoder().encode(JSON.stringify(result)).byteLength >
      2 * 1024 * 1024
    )
      throw new ApiError(413, "validation_error");
    if (
      result.requested_rows !== body.changes.length ||
      result.returned_rows !== body.changes.length ||
      result.rows.length !== body.changes.length ||
      result.base_source !== "client_supplied_reference" ||
      Object.entries(body.context).some(
        ([key, value]) => Reflect.get(result.context, key) !== value,
      ) ||
      body.changes.some((row) => {
        const matches = result.rows.filter(
          (item) => item.row_id === row.row_id,
        );
        return (
          matches.length !== 1 ||
          matches[0].cells.length !== row.cells.length ||
          row.cells.some(
            (cell) =>
              matches[0].cells.filter(
                (item) =>
                  item.field_id === cell.field_id &&
                  item.base === cell.base &&
                  item.proposed === cell.proposed,
              ).length !== 1,
          )
        );
      })
    )
      throw new ApiError(503, "service_unavailable");
    return result;
  },
  importDiagnostics: (
    id: string,
    draftId: string,
    importId: string,
    revision: number,
    draftRevision: number,
    page: number,
    severity: "all" | "error" | "warning",
    signal?: AbortSignal,
  ) =>
    api.request<components["schemas"]["MasterImportObservationsPage"]>(
      `${preview(id, draftId, importId)}/diagnostics?${new URLSearchParams({ expected_revision: String(revision), expected_draft_revision: String(draftRevision), page: String(page), severity })}`,
      "GET",
      undefined,
      signal,
    ),
  queryDraftRows: (
    id: string,
    documentId: string,
    body: Body<"queryMasterDraftRows">,
    signal?: AbortSignal,
  ) =>
    readQuery<components["schemas"]["MasterDraftRowsQueryResult"]>(
      `${draft(id, documentId)}/rows/query`,
      body,
      signal,
    ),
  queryVersionRows: (
    id: string,
    documentId: string,
    body: Body<"queryMasterVersionRows">,
    signal?: AbortSignal,
  ) =>
    readQuery<components["schemas"]["MasterVersionRowsQueryResult"]>(
      `${base(id)}/versions/${encodeURIComponent(documentId)}/rows/query`,
      body,
      signal,
    ),
  queryImportRows: (
    id: string,
    draftId: string,
    documentId: string,
    body: Body<"queryMasterImportRows">,
    signal?: AbortSignal,
  ) =>
    readQuery<components["schemas"]["MasterImportRowsQueryResult"]>(
      `${preview(id, draftId, documentId)}/rows/query`,
      body,
      signal,
    ),
  querySourceRows: (
    id: string,
    documentId: string,
    body: Body<"queryMasterSourceRows">,
    signal?: AbortSignal,
  ) =>
    readQuery<components["schemas"]["MasterSourceRowsQueryResult"]>(
      `${base(id)}/sources/${encodeURIComponent(documentId)}/rows/query`,
      body,
      signal,
    ),
  draftColumnValues: (
    id: string,
    documentId: string,
    body: Body<"queryMasterDraftColumnValues">,
    signal?: AbortSignal,
  ) =>
    readQuery<components["schemas"]["MasterColumnValuesPage"]>(
      `${draft(id, documentId)}/column-values`,
      body,
      signal,
    ),
  versionColumnValues: (
    id: string,
    documentId: string,
    body: Body<"queryMasterVersionColumnValues">,
    signal?: AbortSignal,
  ) =>
    readQuery<components["schemas"]["MasterColumnValuesPage"]>(
      `${base(id)}/versions/${encodeURIComponent(documentId)}/column-values`,
      body,
      signal,
    ),
  importColumnValues: (
    id: string,
    draftId: string,
    documentId: string,
    body: Body<"queryMasterImportColumnValues">,
    signal?: AbortSignal,
  ) =>
    readQuery<components["schemas"]["MasterColumnValuesPage"]>(
      `${preview(id, draftId, documentId)}/column-values`,
      body,
      signal,
    ),
  sourceColumnValues: (
    id: string,
    documentId: string,
    body: Body<"queryMasterSourceColumnValues">,
    signal?: AbortSignal,
  ) =>
    readQuery<components["schemas"]["MasterColumnValuesPage"]>(
      `${base(id)}/sources/${encodeURIComponent(documentId)}/column-values`,
      body,
      signal,
    ),
  comparison: (
    id: string,
    params: operations["compareMasterDocuments"]["parameters"]["query"],
    signal?: AbortSignal,
  ) =>
    api.request<components["schemas"]["MasterComparisonPage"]>(
      `${base(id)}/comparison?${new URLSearchParams(
        Object.entries(params)
          .filter(([, value]) => value !== undefined)
          .map(([key, value]) => [key, String(value)]),
      )}`,
      "GET",
      undefined,
      signal,
    ),
  responsibilities: (id: string, signal?: AbortSignal) =>
    api.request<components["schemas"]["MasterResponsibilities"]>(
      `${base(id)}/responsibilities`,
      "GET",
      undefined,
      signal,
    ),
  responsibilityCandidates: (
    id: string,
    page: number,
    q: string,
    signal?: AbortSignal,
  ) =>
    api.request<components["schemas"]["MasterResponsibilityCandidatesPage"]>(
      `${base(id)}/responsibilities/candidates?${new URLSearchParams({ page: String(page), page_size: "25", ...(q ? { q } : {}) })}`,
      "GET",
      undefined,
      signal,
    ),
  updateResponsibilities: (
    id: string,
    body: Body<"updateMasterResponsibilities">,
  ) =>
    api.request<components["schemas"]["MasterResponsibilities"]>(
      `${base(id)}/responsibilities`,
      "POST",
      body,
    ),
  batchDraft: (
    id: string,
    draftId: string,
    body: Body<"batchMasterDraftRows">,
  ) =>
    api.request<components["schemas"]["MasterDraftRowsBatchResult"]>(
      `${draft(id, draftId)}/rows/batch`,
      "POST",
      body,
    ),
  batchImport: (
    id: string,
    draftId: string,
    importId: string,
    body: Body<"batchMasterImportRows">,
  ) =>
    api.request<components["schemas"]["MasterImportRowsBatchResult"]>(
      `${preview(id, draftId, importId)}/rows/batch`,
      "POST",
      body,
    ),
  get: (id: string, signal?: AbortSignal) =>
    api.request<MasterDetail>(base(id), "GET", undefined, signal),
  periods: (id: string, signal?: AbortSignal) =>
    api.request<PeriodTree>(`${base(id)}/periods`, "GET", undefined, signal),
  sources: (id: string, signal?: AbortSignal) =>
    api.request<SourceTree>(`${base(id)}/sources`, "GET", undefined, signal),
  sourceRows: (
    id: string,
    sourceId: string,
    page: number,
    signal?: AbortSignal,
    filters?: ColumnFilters,
  ) =>
    api.request<components["schemas"]["MasterSourceRowsPage"]>(
      `${base(id)}/sources/${encodeURIComponent(sourceId)}/rows${query(page, "", undefined, filters)}`,
      "GET",
      undefined,
      signal,
    ),
  exportSource: (
    id: string,
    sourceId: string,
    onProgress?: ProgressListener,
    signal?: AbortSignal,
  ) =>
    exportMasterJob(
      id,
      { kind: "source", source_id: sourceId },
      onProgress,
      signal,
    ),
  responsibility: (id: string, signal?: AbortSignal) =>
    api.request<Responsibility>(
      `${base(id)}/responsibility`,
      "GET",
      undefined,
      signal,
    ),
  setResponsibility: (id: string, body: Body<"updateMasterResponsibility">) =>
    api.request<Responsibility>(`${base(id)}/responsibility`, "PATCH", body),
  createDraft: (id: string, body: Body<"createMasterDraft">) =>
    api.request<Draft>(`${base(id)}/drafts`, "POST", body),
  draft: (id: string, draftId: string, signal?: AbortSignal) =>
    api.request<Draft>(draft(id, draftId), "GET", undefined, signal),
  rows: (
    id: string,
    draftId: string,
    page: number,
    q: string,
    signal?: AbortSignal,
    filters?: ColumnFilters,
  ) =>
    api.request<components["schemas"]["MasterRowsPage"]>(
      `${draft(id, draftId)}/rows${query(page, q, undefined, filters)}`,
      "GET",
      undefined,
      signal,
    ),
  addRow: (id: string, draftId: string, body: Body<"createMasterDraftRow">) =>
    api.request<components["schemas"]["MasterRowMutationResult"]>(
      `${draft(id, draftId)}/rows`,
      "POST",
      body,
    ),
  updateRow: (
    id: string,
    draftId: string,
    rowId: string,
    body: Body<"updateMasterDraftRow">,
  ) =>
    api.request<components["schemas"]["MasterRowMutationResult"]>(
      `${draft(id, draftId)}/rows/${encodeURIComponent(rowId)}`,
      "PATCH",
      body,
    ),
  removeRow: (
    id: string,
    draftId: string,
    rowId: string,
    body: Body<"deleteMasterDraftRow">,
  ) =>
    api.request<Draft>(
      `${draft(id, draftId)}/rows/${encodeURIComponent(rowId)}`,
      "DELETE",
      body,
    ),
  addField: (
    id: string,
    draftId: string,
    body: Body<"createMasterDraftField">,
  ) => api.request<Draft>(`${draft(id, draftId)}/fields`, "POST", body),
  updateField: (
    id: string,
    draftId: string,
    fieldId: string,
    body: Body<"updateMasterDraftField">,
  ) =>
    api.request<Draft>(
      `${draft(id, draftId)}/fields/${encodeURIComponent(fieldId)}`,
      "PATCH",
      body,
    ),
  createImport: async (
    id: string,
    draftId: string,
    body: Body<"createMasterImport"> | FormData,
    onProgress?: ProgressListener,
    signal?: AbortSignal,
  ): Promise<ImportPreview> => {
    let input;
    if (body instanceof FormData) {
      const file = body.get("file");
      const revision = Number(body.get("expected_revision"));
      if (file instanceof Blob && file.size > 16 * 1024 * 1024)
        throw new ApiError(413, "validation_error");
      if (
        !(file instanceof Blob) ||
        !file.size ||
        !body.has("expected_revision") ||
        !Number.isInteger(revision) ||
        revision < 0 ||
        body.get("mode") !== "replace"
      )
        throw new ApiError(400, "validation_error");
      input = new FormData();
      input.set("kind", "import");
      input.set("draft_id", draftId);
      input.set("expected_revision", String(revision));
      input.set("file", file);
    } else {
      if (body.mode !== "replace") throw new ApiError(400, "validation_error");
      input = {
        kind: "import" as const,
        draft_id: draftId,
        expected_revision: body.expected_revision,
        source_id: body.source_id,
      };
    }
    const job = await runMasterJob(id, input, onProgress, signal);
    if (
      !job.result ||
      !("import_id" in job.result) ||
      job.result.draft_id !== draftId
    )
      throw new ApiError(503, "service_unavailable");
    const result = await mastersApi.import(
      id,
      draftId,
      job.result.import_id,
      signal,
    );
    completeMasterJob(job);
    return result;
  },
  impact: (
    id: string,
    draftId: string,
    revision: number,
    page: number,
    signal?: AbortSignal,
  ) =>
    api.request<components["schemas"]["MasterDraftImpactPage"]>(
      `${draft(id, draftId)}/impact?expected_revision=${revision}&page=${page}&page_size=50`,
      "GET",
      undefined,
      signal,
    ),
  import: (
    id: string,
    draftId: string,
    importId: string,
    signal?: AbortSignal,
  ) =>
    api.request<ImportPreview>(
      preview(id, draftId, importId),
      "GET",
      undefined,
      signal,
    ),
  importRows: (
    id: string,
    draftId: string,
    importId: string,
    page: number,
    q: string,
    issue: string,
    signal?: AbortSignal,
    filters?: ColumnFilters,
  ) =>
    api.request<components["schemas"]["MasterImportRowsPage"]>(
      `${preview(id, draftId, importId)}/rows${query(page, q, issue, filters)}`,
      "GET",
      undefined,
      signal,
    ),
  updateImportRow: (
    id: string,
    draftId: string,
    importId: string,
    rowId: string,
    body: Body<"updateMasterImportRow">,
  ) =>
    api.request<ImportPreview>(
      `${preview(id, draftId, importId)}/rows/${encodeURIComponent(rowId)}`,
      "PATCH",
      body,
    ),
  retireImportRow: (
    id: string,
    draftId: string,
    importId: string,
    rowId: string,
    body: Body<"retireMasterImportRow">,
  ) =>
    api.request<ImportPreview>(
      `${preview(id, draftId, importId)}/rows/${encodeURIComponent(rowId)}`,
      "DELETE",
      body,
    ),
  validateImport: async (
    id: string,
    draftId: string,
    importId: string,
    body: Body<"validateMasterImport">,
    signal?: AbortSignal,
  ): Promise<ImportPreview> => {
    const job = await runMasterJob(
      id,
      { kind: "validate", draft_id: draftId, import_id: importId, ...body },
      undefined,
      signal,
    );
    if (
      !job.result ||
      !("import_id" in job.result) ||
      job.result.draft_id !== draftId ||
      job.result.import_id !== importId
    )
      throw new ApiError(503, "service_unavailable");
    const result = await mastersApi.import(id, draftId, importId, signal);
    completeMasterJob(job);
    return result;
  },
  confirmImport: (
    id: string,
    draftId: string,
    importId: string,
    body: Body<"confirmMasterImport">,
  ) =>
    api.request<components["schemas"]["MasterImportConfirmResult"]>(
      `${preview(id, draftId, importId)}/confirm`,
      "POST",
      body,
    ),
  validate: (id: string, draftId: string, body: Body<"validateMasterDraft">) =>
    api.request<components["schemas"]["MasterDraftValidation"]>(
      `${draft(id, draftId)}/validate`,
      "POST",
      body,
    ),
  publish: (id: string, draftId: string, body: Body<"publishMasterDraft">) =>
    api.request<Version>(`${draft(id, draftId)}/publish`, "POST", body),
  version: (id: string, versionId: string, signal?: AbortSignal) =>
    api.request<Version>(
      `${base(id)}/versions/${encodeURIComponent(versionId)}`,
      "GET",
      undefined,
      signal,
    ),
  versionRows: (
    id: string,
    versionId: string,
    page: number,
    q: string,
    signal?: AbortSignal,
    filters?: ColumnFilters,
  ) =>
    api.request<components["schemas"]["MasterRowsPage"]>(
      `${base(id)}/versions/${encodeURIComponent(versionId)}/rows${query(page, q, undefined, filters)}`,
      "GET",
      undefined,
      signal,
    ),
  exportDraft: async (
    id: string,
    draftId: string,
    onProgress?: ProgressListener,
    signal?: AbortSignal,
  ): Promise<Blob> => {
    const owner = await mastersApi.draft(id, draftId, signal);
    return exportMasterJob(
      id,
      { kind: "draft", draft_id: draftId, expected_revision: owner.revision },
      onProgress,
      signal,
    );
  },
  template: (id: string, draftId: string, onProgress?: ProgressListener) =>
    download(`${draft(id, draftId)}/template`, onProgress),
  exportVersion: (
    id: string,
    versionId: string,
    onProgress?: ProgressListener,
    signal?: AbortSignal,
  ) =>
    exportMasterJob(
      id,
      { kind: "version", version_id: versionId },
      onProgress,
      signal,
    ),
};
