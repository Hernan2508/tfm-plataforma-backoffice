import { createMasterFacets } from "./facetOptions";
import { type ValueFilters, type RowsSort } from "./queryLimits";
import { useState } from "react";
import { LoadState, Pagination, PageHeading } from "../../shared/ui/feedback";
import { useLoad } from "../../shared/hooks/useLoad";
import { mastersApi } from "./api";
import { MasterGrid } from "./MasterGrid";
import { TableSkeleton } from "../../shared/ui/TableColumns";
import { hasOperation, type Draft, type Version, type Source } from "./model";
import type { components } from "../../contract";
import { displayMasterDate } from "./versionEntries";
import { api, type Me } from "../../shared/api/accessClient";
import { permissionsKey } from "../../shared/access/permissions";
import { versionEntries } from "./versionEntries";
import { UiIcon } from "../../shared/ui/UiIcon";
import { MasterBackLink } from "./MasterBackLink";
import { MasterBreadcrumbs } from "./MasterBreadcrumbs";
import { useMasterAction } from "./useMasterAction";
import { saveWorkbook } from "./download";
import "./masters.css";
import type { ColumnFilters } from "./MasterColumnFilters";
import type { TransferProgress } from "../../shared/api/transfer";
import { TransferStatus } from "../../shared/ui/TransferStatus";
import { documentPeriodLabel, validDailyPeriod } from "./periods";

export type MasterPreviewTarget = {
  id: string;
  kind: "draft" | "version" | "source";
  period: string;
  name: string;
  state?: string;
  source?: Source;
  authorLabel?: string;
  author?: string | null;
  date?: string | null;
};
export function MasterReadPage({
  masterId,
  documentId,
  kind,
  me,
}: {
  masterId: string;
  documentId: string;
  kind: MasterPreviewTarget["kind"];
  me: Me;
}) {
  const context = JSON.stringify([
    me.user.id,
    api.sessionGeneration(),
    permissionsKey(me),
    masterId,
    documentId,
    kind,
  ]);
  const master = useLoad(JSON.stringify(["read-master", context]), (signal) =>
    mastersApi.get(masterId, signal),
  );
  const periods = useLoad(JSON.stringify(["read-periods", context]), (signal) =>
    mastersApi.periods(masterId, signal),
  );
  const target =
    periods.data && master.data
      ? versionEntries(periods.data, master.data.name).find(
          (entry) => entry.id === documentId && entry.kind === kind,
        )
      : undefined;
  return (
    <div className="masters-page master-read-page master-sheet-workspace">
      <MasterBreadcrumbs
        compact
        masterId={masterId}
        name={master.data?.name}
        period={target?.period}
        view="Consulta"
      />
      {!target && (
        <PageHeading
          title={master.data?.name ?? "Consulta de maestra"}
          detail="Consulta de solo lectura"
        />
      )}
      <LoadState
        busy={master.busy || periods.busy}
        error={master.error || periods.error}
      />
      {(master.error || periods.error) && (
        <button
          className="secondary"
          onClick={() => {
            master.reload();
            periods.reload();
          }}
        >
          Reintentar consulta
        </button>
      )}
      {master.data && target && hasOperation(master.data, "read") && (
        <MasterReadDocument
          key={context}
          masterId={masterId}
          context={context}
          userId={me.user.id}
          authorization={permissionsKey(me)}
          target={target}
          canExport={hasOperation(master.data, "export")}
        />
      )}
      {!periods.busy && !periods.error && master.data && !target && (
        <p>
          No se encontró este archivo entre{" "}
          {master.data.period_granularity === "day"
            ? "las fechas autorizadas"
            : "los periodos autorizados"}
          .
        </p>
      )}
    </div>
  );
}
function MasterReadDocument({
  masterId,
  context,
  userId,
  authorization,
  target,
  canExport,
}: {
  masterId: string;
  context: string;
  userId: string;
  authorization: string;
  target: MasterPreviewTarget;
  canExport: boolean;
}) {
  const daily = validDailyPeriod(target.period);
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState<ColumnFilters>({});
  const [valueFilters, setValueFilters] = useState<ValueFilters>({});
  const [sort, setSort] = useState<RowsSort>();
  const action = useMasterAction(context);
  const [transfer, setTransfer] = useState<{
    context: string;
    progress: TransferProgress;
  }>();
  const rowContext = JSON.stringify([
    context,
    masterId,
    target.kind,
    target.id,
  ]);
  const detail = useLoad<Draft | Version | undefined>(
    JSON.stringify(["master-preview-detail", context, target.kind, target.id]),
    (signal) =>
      target.kind === "source"
        ? Promise.resolve(undefined)
        : target.kind === "version"
          ? mastersApi.version(masterId, target.id, signal)
          : mastersApi.draft(masterId, target.id, signal),
  );
  const queryRevision =
    detail.data && "revision" in detail.data ? detail.data.revision : undefined;
  const queryBody = {
    page,
    page_size: 50,
    column_filters: filters,
    column_filters_v2: { version: 2 as const, columns: valueFilters },
    ...(sort ? { sort } : {}),
  };
  const rows = useLoad(
    JSON.stringify([
      "master-preview-rows",
      rowContext,
      page,
      filters,
      valueFilters,
      sort,
      queryRevision,
    ]),
    async (signal) => {
      if (target.kind === "draft" && queryRevision === undefined)
        return undefined;
      const data = await (target.kind === "source"
        ? mastersApi.querySourceRows(masterId, target.id, queryBody, signal)
        : target.kind === "version"
          ? mastersApi.queryVersionRows(masterId, target.id, queryBody, signal)
          : mastersApi.queryDraftRows(
              masterId,
              target.id,
              { ...queryBody, expected_revision: queryRevision! },
              signal,
            ));
      return {
        ...data,
        pageNumber: data.page,
        next: data.next_page === null ? null : String(data.next_page),
        previous:
          data.previous_page === null ? null : String(data.previous_page),
      };
    },
    { preserveDataWithin: rowContext },
  );
  const schema =
    target.kind === "source"
      ? (
          rows.data as
            components["schemas"]["MasterSourceRowsQueryResult"] | undefined
        )?.schema
      : detail.data?.schema;
  return (
    <section className="master-read-document">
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
            {canExport && (
              <div
                className="master-toolbar"
                aria-label="Archivos del documento"
              >
                <button
                  className="master-action"
                  data-icon="download"
                  disabled={action.busy}
                  onClick={() =>
                    void action
                      .run(async (ensureCurrent) => {
                        const report = (progress: TransferProgress) => {
                          ensureCurrent();
                          setTransfer({ context, progress });
                        };
                        report({ phase: "preparing", loaded: 0, total: null });
                        const blob =
                          target.kind === "source"
                            ? await mastersApi.exportSource(
                                masterId,
                                target.id,
                                report,
                                action.signal,
                              )
                            : target.kind === "version"
                              ? await mastersApi.exportVersion(
                                  masterId,
                                  target.id,
                                  report,
                                  action.signal,
                                )
                              : await mastersApi.exportDraft(
                                  masterId,
                                  target.id,
                                  report,
                                  action.signal,
                                );
                        ensureCurrent();
                        saveWorkbook(
                          blob,
                          `maestra-${daily ? "personal-" : ""}${target.period}.xlsx`,
                        );
                      })
                      .catch(() => {})
                      .finally(() =>
                        setTransfer((current) =>
                          current?.context === context ? undefined : current,
                        ),
                      )
                  }
                >
                  <UiIcon name="download" />
                  Exportar documento completo
                </button>
              </div>
            )}

            {target.state && <p className="muted">{target.state}</p>}
            <section className="card master-document-info">
              <p className="master-document-description muted">
                {target.kind === "source"
                  ? "Fuente original registrada · solo lectura. Esta consulta no crea borradores ni importaciones."
                  : target.kind === "version"
                    ? "Publicada. Sus datos y estructura se conservan sin cambios."
                    : "Vista de consulta del borrador. Los cambios se realizan en el editor."}
              </p>
              <dl className="master-document-metadata">
                {target.authorLabel && (
                  <div>
                    <dt>{target.authorLabel}</dt>
                    <dd>{target.author ?? "No registrado"}</dd>
                  </div>
                )}
                <div>
                  <dt>{daily ? "Registro" : "Fecha"}</dt>
                  <dd>
                    {target.date ? (
                      <time dateTime={target.date}>
                        {displayMasterDate(target.date)}
                      </time>
                    ) : (
                      "Fecha no registrada"
                    )}
                  </dd>
                </div>
                {target.source && (
                  <>
                    <div>
                      <dt>{daily ? "Fecha de origen" : "Periodo original"}</dt>
                      <dd>
                        {target.source.original_period ?? "No registrado"}
                      </dd>
                    </div>
                    <div>
                      <dt>
                        {daily ? "Fecha del archivo" : "Periodo asignado"}
                      </dt>
                      <dd>{documentPeriodLabel(target.source.period)}</dd>
                    </div>
                    <div>
                      <dt>
                        {daily
                          ? "Corrección autorizada de fecha"
                          : "Corrección autorizada de periodo"}
                      </dt>
                      <dd>
                        {target.source.period_override ??
                          "Sin corrección registrada"}
                      </dd>
                    </div>
                    <div className="master-metadata-wide">
                      <dt>Contenido mostrado</dt>
                      <dd>
                        Valores originales. La corrección de{" "}
                        {daily ? "fecha" : "periodo"}, si existe, se aplica al
                        importar al borrador.
                      </dd>
                    </div>
                  </>
                )}
                {detail.data && "created_by" in detail.data && (
                  <>
                    {(target.authorLabel !== "Creado por" ||
                      (target.author ?? null) !==
                        (detail.data.created_by?.display_name ?? null)) && (
                      <div>
                        <dt>Creado por</dt>
                        <dd>
                          {detail.data.created_by?.display_name ??
                            "No registrado"}
                        </dd>
                      </div>
                    )}
                    <div>
                      <dt>Procedencia</dt>
                      <dd>
                        {detail.data.base_version_id
                          ? "revisión de una versión publicada"
                          : detail.data.source_id
                            ? "fuente registrada"
                            : "borrador independiente"}
                      </dd>
                    </div>
                  </>
                )}
              </dl>
            </section>
          </div>
        </details>
      </div>
      <section className="card master-document-data">
        <div className="master-data-heading">
          <div>
            <h2>Datos</h2>
            <p className="muted">
              Consulta por columnas y páginas. Los datos de esta vista no se
              editan.
            </p>
          </div>
        </div>
        <TransferStatus
          progress={
            transfer?.context === context ? transfer.progress : undefined
          }
        />
        <div
          className="master-document-feedback"
          data-active={
            !!(
              action.error ||
              detail.error ||
              rows.error ||
              detail.busy ||
              rows.busy ||
              rows.previous
            )
          }
        >
          <LoadState
            error={action.error || detail.error || rows.error}
            busy={false}
          />
          <p role="status">
            {rows.data && (rows.busy || rows.previous || rows.error)
              ? `La consulta aún no se ha actualizado. Se muestran las filas de la página ${rows.data.pageNumber}.`
              : detail.busy || rows.busy
                ? "Cargando datos…"
                : rows.data
                  ? `${rows.data.count.toLocaleString("es-PE")} filas en esta consulta.`
                  : ""}
          </p>
          {(detail.error || rows.error) && (
            <button
              className="secondary"
              onClick={() => {
                detail.reload();
                rows.reload();
              }}
            >
              Reintentar consulta
            </button>
          )}
        </div>
        <div className="master-document-table" aria-busy={rows.busy}>
          {schema && rows.data && !detail.error && rows.status !== 404 && (
            <>
              <MasterGrid
                baselineKey={JSON.stringify([
                  rowContext,
                  page,
                  filters,
                  valueFilters,
                  sort,
                  queryRevision,
                ])}
                facets={createMasterFacets({
                  target: {
                    masterId,
                    id: target.id,
                    kind: target.kind,
                    revision: queryRevision,
                    schemaId: schema.id,
                  },
                  contextKey: JSON.stringify([
                    rowContext,
                    page,
                    filters,
                    valueFilters,
                    queryRevision,
                  ]),
                  legacy: filters,
                  filters: valueFilters,
                  sort,
                  onApply: (legacy, values) => {
                    setFilters(legacy);
                    setValueFilters(values);
                    setPage(1);
                  },
                  onSort: (next) => {
                    setSort(next);
                    setPage(1);
                  },
                  onRefresh: () => {
                    detail.reload();
                    rows.reload();
                  },
                })}
                contextLabel={`${target.name} · ${documentPeriodLabel(target.period)} · Solo lectura`}
                totalCount={rows.data.count}
                pagination={
                  <Pagination
                    page={page}
                    data={rows.data}
                    setPage={setPage}
                    updating={rows.busy || rows.previous || !!rows.error}
                  />
                }
                fields={schema.fields}
                viewIdentity={{
                  userId,
                  masterId,
                  schemaId: schema.id,
                  authorization,
                  context: rowContext,
                }}
                filters={filters}
                filtersDisabled={
                  rows.busy ||
                  rows.denied ||
                  rows.status === 404 ||
                  (rows.previous && !rows.error)
                }
                onFilterChange={(next) => {
                  setFilters(next);
                  setPage(1);
                }}
                rows={rows.data.results}
                readOnly
                busy={rows.busy || rows.previous || !!rows.error}
                offset={(rows.data.pageNumber - 1) * 50}
              />
            </>
          )}
          {!rows.data && rows.busy && (
            <div className="master-document-loading" aria-hidden="true">
              <TableSkeleton
                labels={
                  schema?.fields
                    .filter((field) => !field.retired)
                    .slice(0, 8)
                    .map((field) => field.label) ?? ["Campo", "Valor"]
                }
              />
            </div>
          )}
        </div>
      </section>
    </section>
  );
}
