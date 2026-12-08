import { useLocation, useNavigate } from "react-router";
import { useState } from "react";
import type { components } from "../../contract";
import { MasterImportObservations } from "./MasterImportObservations";
import { exportImportDiagnostics } from "./operationJobs";
import type { GridDiagnostic } from "./gridTypes";
import { TableSkeleton } from "../../shared/ui/TableColumns";
import {
  PageHeading,
  LoadState,
  Notice,
  Pagination,
} from "../../shared/ui/feedback";
import { Form, Field, Select } from "../../shared/ui/forms";
import { UiIcon } from "../../shared/ui/UiIcon";
import { mastersApi } from "./api";
import {
  hasOperation,
  type Draft,
  type Version,
  type ImportPreview,
} from "./model";
import { MasterGrid } from "./MasterGrid";
import { MasterDiagnostics } from "./MasterDiagnostics";
import { MasterStructure } from "./MasterStructure";
import { MasterUpload } from "./MasterUpload";
import { MasterPublishing } from "./MasterPublishing";
import { MasterPreviewActions } from "./MasterPreviewActions";
import { useMasterEditor, type MasterEditorOptions } from "./useMasterEditor";
import "./masters.css";
import { currentLimaPeriod, periodLabel, validDailyPeriod } from "./periods";
import { MasterEmptyDraft } from "./MasterEmptyDraft";
import { MasterBackLink } from "./MasterBackLink";
import { MasterBreadcrumbs } from "./MasterBreadcrumbs";
import { api } from "../../shared/api/accessClient";
import { permissionsKey } from "../../shared/access/permissions";
import { MasterImportGuide } from "./MasterImportGuide";
import { MasterWorkflow } from "./MasterWorkflow";
import { TransferStatus } from "../../shared/ui/TransferStatus";
export function MasterEditorPage(props: MasterEditorOptions) {
  const { masterId, documentId, draftId, mode, me, onPublished } = props;
  const navigate = useNavigate();
  const location = useLocation();
  const [validationDiagnostics, setValidationDiagnostics] = useState<{
    context: string;
    revision: number;
    items: GridDiagnostic[];
  }>();
  const {
    context,
    master,
    document,
    owner,
    page,
    setPage,
    filters,
    setFilters,
    setValueFilters,
    setSort,
    recovery,
    setIssue,
    issueDraft,
    setIssueDraft,
    loaded,
    setSaved,
    rows,
    setDirty,
    dirty,
    leave,
    registerPendingActions,
    facets,
    baselineKey,
    requestTransition,
    refreshRows,
    action,
    notice,
    draft,
    preview,
    period,
    editable,
    blocked,
    commit,
    download,
    transfer,
    saveChanges,
    removeRow,
    delayedLoading,
  } = useMasterEditor(props);
  const daily = master.data?.period_granularity === "day";
  const displayPeriod = daily && period ? periodLabel(period) : period;
  const [locateTarget, setLocateTarget] = useState<{
    rowId: string;
    fieldId: string | null;
    revision: number;
    schemaId: string;
  }>();
  const [jumpError, setJumpError] = useState("");
  const [accessLost, setAccessLost] = useState(false);
  function jumpToObservation(
    item: components["schemas"]["MasterImportObservation"],
  ) {
    if (!preview) return;
    const revision = preview.revision;
    const schemaId = preview.schema.id;
    const draftRevision = preview.draft_revision;
    requestTransition(() => {
      void action
        .run(async (ensureCurrent) => {
          const fresh = await mastersApi.import(
            masterId,
            draftId!,
            documentId,
            action.signal,
          );
          ensureCurrent();
          if (
            fresh.revision !== revision ||
            fresh.draft_revision !== draftRevision ||
            fresh.schema.id !== schemaId
          ) {
            setJumpError(
              "La revisión cambió al resolver los cambios pendientes. Actualiza las observaciones y vuelve a elegir la fila.",
            );
            return;
          }
          setJumpError("");
          setFilters({});
          setValueFilters({});
          setSort(undefined);
          setIssue("all");
          setIssueDraft("all");
          setPage(Math.floor((item.row_position - 1) / 50) + 1);
          setLocateTarget({
            rowId: item.row_id,
            fieldId: item.field_id,
            revision,
            schemaId,
          });
        })
        .catch(() => {});
    });
  }
  const emptyDraft =
    mode === "draft" &&
    draft?.status === "draft" &&
    rows?.count === 0 &&
    !Object.keys(filters).length &&
    !Object.keys(facets?.filters ?? {}).length &&
    !loaded.busy &&
    !loaded.previous &&
    !loaded.error;
  async function openImportPreview(
    work: (signal?: AbortSignal) => Promise<ImportPreview>,
  ) {
    await action.run(async (ensureCurrent) => {
      const result = await work(action.signal);
      ensureCurrent();
      void navigate(
        `/masters/${masterId}/drafts/${documentId}/imports/${result.id}`,
      );
    });
  }
  if (accessLost)
    return (
      <div>
        <MasterBackLink masterId={masterId} />
        <p role="alert">
          El acceso a este documento dejó de estar disponible. La hoja y la
          comparación se han retirado.
        </p>
      </div>
    );
  return (
    <div className="masters-page master-editor-page master-sheet-workspace">
      {leave}
      <MasterBreadcrumbs
        compact
        masterId={masterId}
        name={master.data?.name}
        period={period}
        view={
          mode === "import"
            ? "Importación"
            : mode === "version"
              ? "Publicación"
              : "Editor"
        }
      />
      <div className="master-workspace-bar">
        <MasterBackLink masterId={masterId} />
        <details
          className="master-document-options"
          onKeyDown={(event) => {
            if (event.key === "Escape" && event.currentTarget.open) {
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.open = false;
              event.currentTarget.querySelector("summary")?.focus();
            }
          }}
        >
          <summary>
            <UiIcon name="file" />
            <span>Documento y operaciones</span>
            <span className="master-document-chevron">
              <UiIcon name="chevron" />
            </span>
          </summary>
          <div className="master-document-panel">
            <button
              type="button"
              className="secondary"
              onClick={(event) => {
                const details = event.currentTarget.closest("details");
                if (details) {
                  details.open = false;
                  details.querySelector("summary")?.focus();
                }
              }}
            >
              Cerrar documento y operaciones
            </button>
            <section className="card master-document-heading master-editor-intro">
              {!rows && (
                <PageHeading
                  title={master.data?.name ?? "Hoja de maestra"}
                  detail={`${mode === "version" ? "Versión publicada · solo lectura" : mode === "import" ? "Previsualización editable · aún no incorporada" : "Editor de borrador"}${displayPeriod ? ` · ${displayPeriod}` : ""}`}
                />
              )}
              <LoadState
                busy={master.busy || document.busy}
                error={
                  master.error || document.error || (!owner ? loaded.error : "")
                }
              />
              <div className="master-toolbar">
                {(recovery ||
                  master.error ||
                  document.error ||
                  action.error) && (
                  <button
                    className="secondary"
                    disabled={action.busy || loaded.busy}
                    onClick={refreshRows}
                  >
                    <UiIcon name="audit" />
                    Actualizar lectura
                  </button>
                )}
                {master.data &&
                  owner &&
                  hasOperation(master.data, "export") &&
                  mode !== "import" && (
                    <>
                      <button
                        className="master-action"
                        data-icon="download"
                        disabled={blocked}
                        onClick={() =>
                          void download(
                            (onProgress) =>
                              mode === "version"
                                ? mastersApi.exportVersion(
                                    masterId,
                                    documentId,
                                    onProgress,
                                    action.signal,
                                  )
                                : mastersApi.exportDraft(
                                    masterId,
                                    documentId,
                                    onProgress,
                                    action.signal,
                                  ),
                            "datos",
                          ).catch(() => {})
                        }
                      >
                        <UiIcon name="download" />
                        Exportar documento completo
                      </button>
                      {mode === "draft" && (
                        <button
                          className="master-action"
                          data-icon="file"
                          disabled={blocked}
                          onClick={() =>
                            void download(
                              (onProgress) =>
                                mastersApi.template(
                                  masterId,
                                  documentId,
                                  onProgress,
                                ),
                              "plantilla",
                            ).catch(() => {})
                          }
                        >
                          <UiIcon name="file" />
                          Descargar plantilla Excel
                        </button>
                      )}
                    </>
                  )}
                {master.data &&
                  mode === "draft" &&
                  draft?.status === "draft" &&
                  hasOperation(master.data, "import") && (
                    <MasterUpload
                      masterId={masterId}
                      draftId={documentId}
                      revision={draft.revision}
                      disabled={blocked}
                      onCreate={openImportPreview}
                    />
                  )}
              </div>
              <div className="master-inline-feedback" role="alert">
                {action.error}
              </div>
              <div className="master-inline-feedback" role="status">
                {notice}
              </div>
              {master.data && owner && (
                <p className="muted master-document-description">
                  {mode === "version"
                    ? `Versión ${(owner as Version).version_number}. Conserva su estructura y datos originales.`
                    : `Revisión ${(owner as Draft | ImportPreview).revision}. ${emptyDraft ? "Este borrador todavía no tiene datos." : editable ? "Puedes editar según tus permisos." : "Solo lectura con tus permisos actuales."}`}
                </p>
              )}
              {master.data && owner && (
                <>
                  <MasterWorkflow
                    draft={draft}
                    preview={preview}
                    published={mode === "version"}
                    dirty={dirty}
                    hasRows={(rows?.count ?? 0) > 0}
                  />
                </>
              )}
            </section>
            {master.data && owner && (
              <>
                {mode === "import" && (
                  <Form
                    text="Aplicar diagnóstico"
                    disabled={action.busy || loaded.busy}
                    success={false}
                    reset={false}
                    submit={async (values) => {
                      requestTransition(() => {
                        setIssue(values.issue ?? "all");
                        setPage(1);
                      });
                    }}
                  >
                    <div className="filters">
                      {mode === "import" && (
                        <Select
                          name="issue"
                          label="Diagnósticos de las filas"
                          required={false}
                          value={issueDraft}
                          onChange={setIssueDraft}
                        >
                          <option value="all">Todas</option>
                          <option value="error">Con errores</option>
                          <option value="warning">Con avisos</option>
                        </Select>
                      )}
                    </div>
                  </Form>
                )}
                {mode === "import" && preview && (
                  <MasterImportObservations
                    key={`${context}:${preview.revision}:${preview.draft_revision}`}
                    masterId={masterId}
                    draftId={draftId!}
                    preview={preview}
                    disabled={action.busy || loaded.busy || loaded.previous}
                    canExport={
                      hasOperation(master.data, "export") &&
                      hasOperation(master.data, "import") &&
                      !dirty
                    }
                    onJump={jumpToObservation}
                    onAccessLost={() => {
                      setAccessLost(true);
                      master.reload();
                      document.reload();
                      loaded.reload();
                    }}
                    onReport={() =>
                      void download(
                        (onProgress) =>
                          exportImportDiagnostics(
                            masterId,
                            draftId!,
                            preview.id,
                            preview.revision,
                            preview.draft_revision,
                            onProgress,
                            action.signal,
                          ),
                        "observaciones",
                      ).catch(() => {})
                    }
                  />
                )}
                {jumpError && <p role="alert">{jumpError}</p>}
                {mode === "import" && preview && (
                  <MasterImportGuide
                    key={`${context}:${preview.id}`}
                    masterId={masterId}
                    draftId={draftId!}
                    preview={preview}
                    disabled={blocked}
                    diagnostics={
                      <MasterDiagnostics items={preview.diagnostics} />
                    }
                  >
                    {preview.status === "preview" &&
                      draft?.status === "draft" &&
                      hasOperation(master.data, "import") && (
                        <MasterPreviewActions
                          masterId={masterId}
                          draftId={draftId!}
                          preview={preview}
                          disabled={blocked}
                          discard={
                            master.data.can_discard_import && draft
                              ? {
                                  name: master.data.name,
                                  period: draft.period,
                                  run: async () => {
                                    await mastersApi.discardImport(
                                      masterId,
                                      draft.id,
                                      preview.id,
                                      preview.revision,
                                      draft.revision,
                                    );
                                    void navigate(
                                      `/masters/${masterId}/drafts/${draft.id}`,
                                      {
                                        replace: true,
                                        state: { discardedImport: draft.id },
                                      },
                                    );
                                  },
                                }
                              : undefined
                          }
                          onValidate={async (work) =>
                            commit(async (signal) => ({
                              owner: await work(signal),
                            }))
                          }
                          onConfirm={async (work) => {
                            await action.run(async (ensureCurrent) => {
                              const result = await work();
                              ensureCurrent();
                              setSaved({ context, document: result.import });
                              void navigate(
                                `/masters/${masterId}/drafts/${result.draft.id}`,
                              );
                            });
                          }}
                        />
                      )}
                  </MasterImportGuide>
                )}
                {mode === "draft" && draft?.status === "draft" && (
                  <>
                    {location.state?.discardedImport === draft.id && (
                      <Notice message="Importación descartada." />
                    )}
                    {hasOperation(master.data, "structure") && (
                      <MasterStructure
                        context={context}
                        masterId={masterId}
                        draft={draft}
                        disabled={blocked}
                        onChange={async (work) =>
                          commit(async () => ({ owner: await work() }))
                        }
                      />
                    )}
                    {(hasOperation(master.data, "edit") ||
                      (hasOperation(master.data, "publish") &&
                        master.data.responsibles.some(
                          (person) => person.id === me.user.id,
                        ))) && (
                      <MasterPublishing
                        masterId={masterId}
                        draft={draft}
                        disabled={blocked}
                        canValidate={hasOperation(master.data, "edit")}
                        canPublish={
                          hasOperation(master.data, "publish") &&
                          master.data.responsibles.some(
                            (person) => person.id === me.user.id,
                          )
                        }
                        onValidate={async (work) =>
                          action.run(async (ensureCurrent) => {
                            const result = await work();
                            ensureCurrent();
                            setValidationDiagnostics({
                              context,
                              revision: result.draft.revision,
                              items: result.diagnostics,
                            });
                            setSaved({
                              context,
                              document: { ...draft, ...result.draft },
                            });
                            return result;
                          })
                        }
                        onPublish={async (work) => {
                          await action.run(async (ensureCurrent) => {
                            const result = await work();
                            ensureCurrent();
                            let warning = "";
                            try {
                              await onPublished?.();
                            } catch {
                              warning =
                                "La versión se publicó, pero no pudimos actualizar las notificaciones.";
                            }
                            ensureCurrent();
                            void navigate(
                              `/masters/${masterId}/versions/${result.id}`,
                              {
                                state: {
                                  notice: warning || "Versión publicada.",
                                },
                              },
                            );
                          });
                        }}
                      />
                    )}
                  </>
                )}
                {mode === "version" && hasOperation(master.data, "edit") && (
                  <details className="card">
                    <summary>Crear borrador desde esta versión</summary>
                    <p>
                      Se copiarán los datos y la estructura a un borrador nuevo.
                      La versión publicada permanece inalterada.
                    </p>
                    <Form
                      text="Crear borrador desde versión"
                      submitIcon="edit"
                      disabled={blocked}
                      success={false}
                      reset={false}
                      submit={async (values) => {
                        if (daily && !validDailyPeriod(values.period))
                          throw new Error("Selecciona una fecha válida.");
                        await action.run(async (ensureCurrent) => {
                          const result = await mastersApi.createDraft(
                            masterId,
                            {
                              expected_revision: master.data!.revision,
                              period: values.period,
                              base_version_id: documentId,
                            },
                          );
                          ensureCurrent();
                          void navigate(
                            `/masters/${masterId}/drafts/${result.id}`,
                          );
                        });
                      }}
                    >
                      <Field
                        name="period"
                        label={
                          daily
                            ? "Fecha del nuevo borrador"
                            : "Periodo del nuevo borrador"
                        }
                        type={daily ? "date" : "month"}
                        defaultValue={currentLimaPeriod(
                          master.data.period_granularity,
                        )}
                      />
                      <label className="check">
                        <input type="checkbox" required />
                        Confirmo crear un borrador independiente con esta
                        versión y{" "}
                        {daily
                          ? "la fecha seleccionada"
                          : "el periodo seleccionado"}
                        .
                      </label>
                    </Form>
                  </details>
                )}
              </>
            )}
          </div>
        </details>
      </div>
      <TransferStatus progress={transfer} />
      {master.data && owner && (
        <>
          <div
            className="master-rows-feedback"
            data-active={!!(loaded.error || loaded.busy || loaded.previous)}
            role="region"
            aria-label="Estado de la consulta de filas"
          >
            <p
              role={loaded.error ? "alert" : "status"}
              tabIndex={loaded.error ? 0 : undefined}
            >
              {loaded.error
                ? `${loaded.error}${rows ? " Se muestran filas anteriores." : ""}`
                : loaded.busy || loaded.previous
                  ? rows
                    ? "Actualizando filas; se muestran las de la consulta anterior."
                    : "Cargando filas…"
                  : rows
                    ? `${rows.count.toLocaleString("es-PE")} filas en esta consulta.`
                    : ""}
            </p>
            {loaded.error && (
              <button className="secondary" onClick={refreshRows}>
                Reintentar filas
              </button>
            )}
          </div>
          {emptyDraft && !dirty && draft && (
            <MasterEmptyDraft
              master={master.data}
              draft={draft}
              context={context}
              disabled={blocked}
              onPreview={openImportPreview}
            />
          )}
          {rows && !accessLost && (
            <MasterGrid
              key={context}
              masterId={masterId}
              conflictContext={
                mode === "import" && preview
                  ? {
                      kind: "import",
                      draft_id: draftId!,
                      import_id: documentId,
                      base_revision: preview.revision,
                      base_draft_revision: preview.draft_revision,
                    }
                  : mode === "draft" && draft
                    ? {
                        kind: "draft",
                        draft_id: documentId,
                        base_revision: draft.revision,
                      }
                    : undefined
              }
              onAccessLost={() => {
                setAccessLost(true);
                master.reload();
                document.reload();
                loaded.reload();
              }}
              locateTarget={
                !loaded.busy &&
                !loaded.previous &&
                !loaded.error &&
                rows.context?.revision === locateTarget?.revision &&
                rows.context?.schema_id === locateTarget?.schemaId &&
                preview?.revision === locateTarget?.revision &&
                preview?.schema.id === locateTarget?.schemaId
                  ? locateTarget
                  : undefined
              }
              onPendingActions={registerPendingActions}
              facets={facets}
              baselineKey={baselineKey}
              contextLabel={`${master.data?.name ?? "Maestra"} · ${displayPeriod ?? ""} · ${mode === "version" ? `Versión ${(owner as Version).version_number}` : mode === "import" ? `Importación · Revisión ${preview?.revision}` : `Borrador · Revisión ${draft?.revision}`} · ${editable ? "Edición" : "Solo lectura"}`}
              pagination={
                !emptyDraft ? (
                  <Pagination
                    page={page}
                    data={rows}
                    updating={action.busy || loaded.busy || loaded.previous}
                    setPage={(next) => requestTransition(() => setPage(next))}
                  />
                ) : undefined
              }
              fields={owner.schema.fields}
              diagnostics={
                validationDiagnostics?.context === context &&
                validationDiagnostics.revision === draft?.revision
                  ? validationDiagnostics.items
                  : []
              }
              viewIdentity={{
                userId: me.user.id,
                masterId,
                schemaId: owner.schema.id,
                authorization: permissionsKey(me),
                context: `${context}:${api.sessionGeneration()}`,
              }}
              filters={filters}
              filtersDisabled={
                action.busy || loaded.busy || (loaded.previous && !loaded.error)
              }
              onFilterChange={(next) => {
                setFilters(next);
                setPage(1);
              }}
              rows={rows.results}
              readOnly={!editable}
              busy={action.busy || loaded.busy || loaded.previous}
              offset={(rows.pageNumber - 1) * 50}
              totalCount={
                mode === "import"
                  ? preview?.row_count
                  : (draft?.validation_summary.row_count ?? rows.count)
              }
              period={period}
              onSaveChanges={editable ? saveChanges : undefined}
              onRemove={editable ? removeRow : undefined}
              onDirtyChange={setDirty}
            />
          )}
          {!rows && (
            <div
              className={`master-grid-placeholder${delayedLoading ? " is-loading" : ""}`}
              aria-hidden="true"
            >
              {delayedLoading && (
                <TableSkeleton
                  labels={owner.schema.fields
                    .filter((field) => !field.retired)
                    .slice(0, 8)
                    .map((field) => field.label)}
                />
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
