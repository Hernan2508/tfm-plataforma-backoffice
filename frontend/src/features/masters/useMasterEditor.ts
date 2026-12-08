import { createMasterFacets } from "./facetOptions";
import { type ValueFilters, type RowsSort } from "./queryLimits";
import { useCallback, useRef, useState } from "react";
import {
  useMasterPendingTransition,
  type PendingMasterActions,
} from "./pendingMasterChanges";
import { useLocation } from "react-router";
import {
  api,
  ApiError,
  type Me,
  type Page,
} from "../../shared/api/accessClient";
import { permissionsKey } from "../../shared/access/permissions";
import { useLoad } from "../../shared/hooks/useLoad";
import { mastersApi } from "./api";
import {
  hasOperation,
  type Draft,
  type Version,
  type ImportPreview,
} from "./model";
import type { GridRow, GridChanges } from "./gridTypes";
import { useRequestId } from "./useRequestId";
import { projectSavedBatch } from "./batchProjection";
import { useMasterAction } from "./useMasterAction";
import { useUnsavedMasterCell } from "./useUnsavedMasterCell";
import { saveWorkbook } from "./download";
import type {
  TransferProgress,
  ProgressListener,
} from "../../shared/api/transfer";
import { useDelayedLoading } from "../../shared/hooks/useDelayedLoading";
import type { ColumnFilters } from "./MasterColumnFilters";
type Document = Draft | Version | ImportPreview;
type RowsPage = Page<GridRow> & {
  pageNumber: number;
  context?: { schema_id: string; revision: number | null };
};
export type MasterEditorOptions = {
  masterId: string;
  documentId: string;
  draftId?: string;
  mode: "draft" | "import" | "version";
  me: Me;
  onPublished?: () => Promise<void>;
};

export function useMasterEditor({
  masterId,
  documentId,
  draftId,
  mode,
  me,
}: MasterEditorOptions) {
  const context = JSON.stringify([
    me.user.id,
    api.sessionGeneration(),
    permissionsKey(me),
    masterId,
    documentId,
    draftId,
    mode,
  ]);
  const master = useLoad(JSON.stringify(["editor-master", context]), (signal) =>
    mastersApi.get(masterId, signal),
  );
  const document = useLoad(
    JSON.stringify(["editor-document", context]),
    async (signal) => {
      if (mode === "version")
        return {
          document: (await mastersApi.version(
            masterId,
            documentId,
            signal,
          )) as Document,
          draft: undefined,
        };
      if (mode === "import") {
        const [preview, draft] = await Promise.all([
          mastersApi.import(masterId, draftId!, documentId, signal),
          mastersApi.draft(masterId, draftId!, signal),
        ]);
        return { document: preview as Document, draft };
      }
      const draft = await mastersApi.draft(masterId, documentId, signal);
      return { document: draft as Document, draft };
    },
  );
  const [saved, setSaved] = useState<{ context: string; document: Document }>();
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState<ColumnFilters>({});
  const [valueFilters, setValueFilters] = useState<ValueFilters>({});
  const [sort, setSort] = useState<RowsSort>();
  const [recovery, setRecovery] = useState(false);
  const [issue, setIssue] = useState("all");
  const [issueDraft, setIssueDraft] = useState("all");
  const queryOwner =
    saved?.context === context ? saved.document : document.data?.document;
  const queryRevision =
    queryOwner && "revision" in queryOwner ? queryOwner.revision : undefined;
  const keyForRevision = (revision: number | undefined) =>
    JSON.stringify([
      "master-editor-rows",
      context,
      page,
      filters,
      valueFilters,
      sort,
      issue,
      revision,
    ]);
  const queryKey = keyForRevision(queryRevision);
  const queryBody = {
    page,
    page_size: 50,
    column_filters: filters,
    column_filters_v2: { version: 2 as const, columns: valueFilters },
    ...(sort ? { sort } : {}),
  };
  const readRows = async (signal?: AbortSignal): Promise<RowsPage> => {
    if (mode !== "version" && queryRevision === undefined)
      throw new ApiError(409, "conflict");
    const result = await (mode === "version"
      ? mastersApi.queryVersionRows(masterId, documentId, queryBody, signal)
      : mode === "import"
        ? mastersApi.queryImportRows(
            masterId,
            draftId!,
            documentId,
            {
              ...queryBody,
              expected_revision: queryRevision!,
              issue: issue as "all" | "error" | "warning",
            },
            signal,
          )
        : mastersApi.queryDraftRows(
            masterId,
            documentId,
            { ...queryBody, expected_revision: queryRevision! },
            signal,
          ));
    return {
      ...result,
      pageNumber: result.page,
      next: result.next_page === null ? null : String(result.next_page),
      previous:
        result.previous_page === null ? null : String(result.previous_page),
    };
  };
  const loaded = useLoad(
    queryKey,
    (signal) =>
      mode === "version" || queryRevision !== undefined
        ? readRows(signal)
        : Promise.resolve(undefined),
    { preserveDataWithin: context },
  );
  const unavailable = [master.status, document.status, loaded.status].some(
    (status) => [401, 403, 404].includes(status ?? 0),
  );
  const owner = unavailable
    ? undefined
    : saved?.context === context
      ? saved.document
      : document.data?.document;
  const [accepted, setAccepted] = useState<{
    key: string;
    page: RowsPage;
    base?: RowsPage;
  }>();
  const rows = unavailable
    ? undefined
    : accepted?.key === queryKey && accepted.base === loaded.data
      ? accepted.page
      : loaded.data;
  const [dirty, setDirty] = useState(false);
  const pendingActions = useRef<PendingMasterActions | undefined>(undefined);
  const registerPendingActions = useCallback(
    (actions: PendingMasterActions | undefined) => {
      pendingActions.current = actions;
    },
    [],
  );
  const routeLeave = useUnsavedMasterCell(dirty, pendingActions);
  const pendingTransition = useMasterPendingTransition(
    dirty,
    pendingActions,
    context,
  );
  const leave = pendingTransition.dialog ?? routeLeave;
  const action = useMasterAction(context, () => {
    setSaved(undefined);
    setAccepted(undefined);
    master.reload();
    document.reload();
    loaded.reload();
  });
  const navigationState: unknown = useLocation().state;
  const initialNotice =
    typeof navigationState === "object" &&
    navigationState !== null &&
    "notice" in navigationState &&
    typeof navigationState.notice === "string"
      ? navigationState.notice
      : "";
  const [notice, setNotice] = useState(initialNotice);
  const draft = mode === "draft" ? (owner as Draft) : document.data?.draft;
  const preview = mode === "import" ? (owner as ImportPreview) : undefined;
  const period = owner && "period" in owner ? owner.period : draft?.period;
  const editable =
    !!master.data &&
    !!owner &&
    mode !== "version" &&
    (mode === "import"
      ? preview?.status === "preview" &&
        draft?.status === "draft" &&
        hasOperation(master.data, "import") &&
        hasOperation(master.data, "edit")
      : draft?.status === "draft" && hasOperation(master.data, "edit"));
  const blocked = action.busy || dirty || loaded.busy || loaded.previous;
  function refreshRows() {
    pendingTransition.request(() => {
      void action
        .run(async (ensureCurrent) => {
          const fresh =
            mode === "version"
              ? await mastersApi.version(masterId, documentId)
              : mode === "import"
                ? await mastersApi.import(masterId, draftId!, documentId)
                : await mastersApi.draft(masterId, documentId);
          ensureCurrent();
          setSaved({ context, document: fresh });
          setAccepted(undefined);
          setRecovery(false);
          loaded.reload();
        })
        .catch(() => {});
    });
  }
  const delayedLoading = useDelayedLoading(loaded.busy && !rows);
  async function commit(
    work: (
      signal?: AbortSignal,
    ) => Promise<{ owner: Document; row?: GridRow; removedId?: string }>,
  ) {
    await action.run(async (ensureCurrent) => {
      setNotice("");
      const result = await work(action.signal);
      ensureCurrent();
      setSaved({ context, document: result.owner });
      setRecovery(false);
      setNotice(
        mode === "import"
          ? "Corrección guardada en la previsualización."
          : "Cambios guardados en el borrador.",
      );
      if (rows) {
        let results = rows.results;
        if (result.row) {
          const changed = result.row;
          results = results.map((row) =>
            row.id === changed.id
              ? {
                  ...row,
                  ...changed,
                  values: { ...row.values, ...changed.values },
                }
              : row,
          );
        }
        if (result.removedId)
          results = results.filter((row) => row.id !== result.removedId);
        setAccepted({
          key: queryKey,
          base: loaded.data,
          page: {
            ...rows,
            count: result.removedId ? Math.max(0, rows.count - 1) : rows.count,
            results,
          },
        });
      }
      const currentFields = new Set(
        result.owner.schema.fields
          .filter((field) => !field.retired)
          .map((field) => field.id),
      );
      if (
        Object.keys(filters).some((id) => !currentFields.has(id)) ||
        Object.keys(valueFilters).some((id) => !currentFields.has(id)) ||
        (sort && !currentFields.has(sort.field_id))
      ) {
        setFilters(
          Object.fromEntries(
            Object.entries(filters).filter(([id]) => currentFields.has(id)),
          ),
        );
        setValueFilters(
          Object.fromEntries(
            Object.entries(valueFilters).filter(([id]) =>
              currentFields.has(id),
            ),
          ),
        );
        if (sort && !currentFields.has(sort.field_id)) setSort(undefined);
        setPage(1);
      } else loaded.reload();
    });
  }
  const batchRequestId = useRequestId();
  async function saveChanges(changes: GridChanges, onCommitted?: () => void) {
    if (!editable || !owner) throw new ApiError(403, "permission_denied");
    const size = changes.updates.length + changes.creates.length;
    if (!size || size > 500) {
      const failure = new ApiError(400, "validation_error");
      failure.message =
        "Guarda entre 1 y 500 filas modificadas o nuevas a la vez.";
      throw failure;
    }
    const body = {
      request_id: batchRequestId(
        JSON.stringify([
          context,
          draft?.revision,
          preview?.revision,
          preview?.draft_revision,
          changes,
        ]),
      ),
      expected_revision:
        mode === "import" ? preview!.revision : draft!.revision,
      updates: changes.updates,
      creates: changes.creates,
      ...(mode === "import"
        ? { expected_draft_revision: preview!.draft_revision }
        : {}),
    };
    if (
      new TextEncoder().encode(JSON.stringify(body)).byteLength >
      2 * 1024 * 1024
    ) {
      const failure = new ApiError(400, "validation_error");
      failure.message =
        "El bloque supera 2 MiB. Reduce el contenido antes de guardarlo.";
      throw failure;
    }
    await action.run(async (ensureCurrent) => {
      const receipt =
        mode === "import"
          ? await mastersApi.batchImport(masterId, draftId!, documentId, body)
          : await mastersApi.batchDraft(masterId, documentId, body);
      ensureCurrent();
      setSaved({
        context,
        document:
          mode === "import"
            ? {
                ...preview!,
                revision:
                  "revision" in receipt ? receipt.revision : preview!.revision,
                draft_revision: receipt.draft_revision,
                error_count: receipt.validation_summary.error_count,
                warning_count: receipt.validation_summary.warning_count,
                row_count: receipt.validation_summary.row_count,
                can_confirm: "can_confirm" in receipt && receipt.can_confirm,
                diagnostics: [],
              }
            : {
                ...draft!,
                revision: receipt.draft_revision,
                validated_revision: null,
                validation_summary: receipt.validation_summary,
              },
      });
      if (rows)
        setAccepted({
          key: keyForRevision(
            mode === "import" && "revision" in receipt
              ? receipt.revision
              : receipt.draft_revision,
          ),
          base: loaded.data,
          page: projectSavedBatch(rows, changes, owner.schema.fields, period!),
        });
      setNotice(
        mode === "import"
          ? "Cambios guardados en la previsualización; todavía no incorporados ni publicados."
          : "Cambios guardados en el borrador.",
      );
      onCommitted?.();
      try {
        const freshOwner =
          mode === "import"
            ? await mastersApi.import(masterId, draftId!, documentId)
            : await mastersApi.draft(masterId, documentId);
        ensureCurrent();
        const committedRevision =
          mode === "import" && "revision" in receipt
            ? receipt.revision
            : receipt.draft_revision;
        if (freshOwner.revision >= committedRevision)
          setSaved({ context, document: freshOwner });
        setRecovery(false);
      } catch (failure) {
        ensureCurrent();
        setNotice(
          "Los cambios se guardaron, pero está pendiente actualizar la lectura. No repitas el guardado; usa Actualizar lectura.",
        );
        setRecovery(true);
        if (
          failure instanceof ApiError &&
          [401, 403, 404].includes(failure.status)
        ) {
          setSaved(undefined);
          setAccepted(undefined);
          master.reload();
          document.reload();
          loaded.reload();
        }
      }
    });
  }
  async function removeRow(id: string) {
    if (!editable) throw new Error("Esta vista es de solo lectura.");
    await commit(async () =>
      mode === "import"
        ? {
            owner: await mastersApi.retireImportRow(
              masterId,
              draftId!,
              documentId,
              id,
              {
                expected_revision: preview!.revision,
                expected_draft_revision: preview!.draft_revision,
              },
            ),
            removedId: id,
          }
        : {
            owner: await mastersApi.removeRow(masterId, documentId, id, {
              expected_revision: draft!.revision,
            }),
            removedId: id,
          },
    );
  }
  const [transfer, setTransfer] = useState<TransferProgress>();
  async function download(
    work: (onProgress: ProgressListener) => Promise<Blob>,
    suffix: string,
  ) {
    setTransfer({ phase: "preparing", loaded: 0, total: null });
    try {
      await action.run(async (ensureCurrent) => {
        const blob = await work(setTransfer);
        ensureCurrent();
        const name =
          master.data?.period_granularity === "day"
            ? "maestra-personal"
            : "maestra";
        saveWorkbook(blob, `${name}-${period}-${suffix}.xlsx`);
      });
    } finally {
      setTransfer(undefined);
    }
  }
  return {
    context,
    transfer,
    master,
    document,
    owner,
    page,
    setPage,
    filters,
    setFilters,
    valueFilters,
    setValueFilters,
    sort,
    setSort,
    queryBody,
    baselineKey: queryKey,
    facets: owner
      ? createMasterFacets({
          target: {
            masterId,
            id: documentId,
            draftId,
            kind: mode,
            revision: queryRevision,
            schemaId: owner.schema.id,
          },
          contextKey: queryKey,
          onRefresh: refreshRows,
          legacy: filters,
          filters: valueFilters,
          sort,
          issue:
            mode === "import"
              ? (issue as "all" | "error" | "warning")
              : undefined,
          onApply: (legacy, values) => {
            setFilters(legacy);
            setValueFilters(values);
            setPage(1);
          },
          onSort: (next) => {
            setSort(next);
            setPage(1);
          },
        })
      : undefined,
    recovery: recovery || !!(accepted?.key === queryKey && loaded.error),
    setRecovery,
    setIssue,
    refreshRows,
    issueDraft,
    setIssueDraft,
    loaded,
    setAccepted,
    setSaved,
    setNotice,
    rows,
    setDirty,
    dirty,
    leave,
    registerPendingActions,
    requestTransition: pendingTransition.request,
    action,
    notice:
      accepted?.key === queryKey && loaded.error
        ? "Los cambios se guardaron, pero está pendiente actualizar la lectura. No repitas el guardado; usa Actualizar lectura."
        : notice,
    draft,
    preview,
    period,
    editable,
    blocked,
    commit,
    download,
    saveChanges,
    removeRow,
    delayedLoading,
  };
}
