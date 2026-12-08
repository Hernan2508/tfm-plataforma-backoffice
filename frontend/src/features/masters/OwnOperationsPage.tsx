import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { components } from "../../contract";
import { api, ApiError, type Me } from "../../shared/api/accessClient";
import { permissionsKey } from "../../shared/access/permissions";
import { useLoad } from "../../shared/hooks/useLoad";
import { PageHeading, LoadState, Pagination } from "../../shared/ui/feedback";
import { Select } from "../../shared/ui/forms";
import { TransferStatus } from "../../shared/ui/TransferStatus";
import type { TransferProgress } from "../../shared/api/transfer";
import { UiIcon } from "../../shared/ui/UiIcon";
import { useMasterAction } from "./useMasterAction";
import { operationJobsApi, downloadOperationJob } from "./operationJobs";
import { saveWorkbook } from "./download";
import { personalDate } from "../../shared/personalTime";
import "./masters.css";
type Item = components["schemas"]["OwnOperationJobListItem"];
const kinds = {
  import: "Importación",
  validate: "Validación",
  export: "Exportación",
};
const statuses = {
  queued: "En cola",
  running: "En curso",
  succeeded: "Completada",
  failed: "Fallida",
  cancelled: "Cancelada",
};
export function operationTarget(item: Item) {
  const prefix = `/masters/${encodeURIComponent(item.master.id)}`;
  const context = item.context;
  const paths: string[] =
    context.kind === "source"
      ? [`${prefix}/sources/${encodeURIComponent(context.source_id)}/view`]
      : context.kind === "version"
        ? [
            `${prefix}/versions/${encodeURIComponent(context.version_id)}`,
            `${prefix}/versions/${encodeURIComponent(context.version_id)}/view`,
          ]
        : [
            `${prefix}/drafts/${encodeURIComponent(context.draft_id)}`,
            ...(context.kind === "import"
              ? [
                  `${prefix}/drafts/${encodeURIComponent(context.draft_id)}/imports/${encodeURIComponent(context.import_id)}`,
                ]
              : []),
          ];
  if (
    item.job.result &&
    "import_id" in item.job.result &&
    (context.kind === "draft" || context.kind === "import") &&
    item.job.result.draft_id === context.draft_id
  )
    paths.push(
      `${prefix}/drafts/${encodeURIComponent(context.draft_id)}/imports/${encodeURIComponent(item.job.result.import_id)}`,
    );
  return item.target_url && paths.includes(item.target_url)
    ? item.target_url
    : undefined;
}
export function OwnOperationsPage({ me }: { me: Me }) {
  const context = JSON.stringify([
    me.user.id,
    api.sessionGeneration(),
    permissionsKey(me),
  ]);
  const [filter, setFilter] = useState<{
    kind: "" | Item["job"]["kind"];
    status: "" | Item["job"]["status"];
    page: number;
  }>({ kind: "", status: "", page: 1 });
  const loaded = useLoad(
    JSON.stringify(["own-operations", context, filter]),
    (signal) =>
      operationJobsApi.list(
        {
          page: filter.page,
          ...(filter.kind ? { kind: filter.kind } : {}),
          ...(filter.status ? { status: filter.status } : {}),
        },
        signal,
      ),
  );
  const action = useMasterAction(context, loaded.reload);
  const [progress, setProgress] = useState<TransferProgress>();
  const deadline = useRef(Date.now() + 600_000);
  const running = !!loaded.data?.results.some(({ job }) =>
    ["queued", "running"].includes(job.status),
  );
  useEffect(() => {
    if (!running || loaded.busy || loaded.error) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      if (
        document.visibilityState !== "hidden" &&
        Date.now() < deadline.current
      )
        loaded.reload();
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") clearTimeout(timer);
      else refresh();
    };
    if (document.visibilityState !== "hidden" && Date.now() < deadline.current)
      timer = setTimeout(refresh, 15_000);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [running, loaded]);
  return (
    <div>
      <PageHeading
        title="Mis operaciones"
        detail="Consulta el avance de tus cargas, validaciones y descargas"
      />
      <div className="filters own-operations-filters">
        <Select
          label="Tipo de operación"
          name="kind"
          required={false}
          value={filter.kind}
          onChange={(kind) =>
            setFilter({ ...filter, kind: kind as typeof filter.kind, page: 1 })
          }
        >
          <option value="">Todas</option>
          {Object.entries(kinds).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
        <Select
          label="Estado de operación"
          name="status"
          required={false}
          value={filter.status}
          onChange={(status) =>
            setFilter({
              ...filter,
              status: status as typeof filter.status,
              page: 1,
            })
          }
        >
          <option value="">Todos</option>
          {Object.entries(statuses).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
        <button
          type="button"
          className="secondary"
          disabled={loaded.busy || action.busy}
          onClick={() => {
            deadline.current = Date.now() + 600_000;
            loaded.reload();
          }}
        >
          <UiIcon name="clock" />
          Actualizar operaciones
        </button>
      </div>
      <LoadState busy={loaded.busy} error={loaded.error || action.error} />
      <TransferStatus progress={progress} />
      {running && (
        <small className="muted">
          La actualización automática se limita a diez minutos con esta página
          visible. Puedes volver a consultar cuando lo necesites.
        </small>
      )}
      {loaded.data && (
        <>
          <div className="table-scroll">
            <table>
              <caption>
                {loaded.data.count} operaciones visibles con tu acceso actual
              </caption>
              <thead>
                <tr>
                  <th>Operación</th>
                  <th>Maestra y periodo</th>
                  <th>Inicio · Lima</th>
                  <th>Estado</th>
                  <th>Progreso</th>
                  <th>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {loaded.data.results.map((item) => {
                  const { job } = item;
                  const target = operationTarget(item);
                  const artifact =
                    job.result && "download_url" in job.result
                      ? job.result
                      : undefined;
                  const valid =
                    !!artifact && Date.parse(artifact.expires_at) > Date.now();
                  return (
                    <tr key={job.id}>
                      <td>
                        {item.purpose === "diagnostics"
                          ? "Informe de observaciones"
                          : kinds[job.kind]}
                      </td>
                      <td>
                        {item.master.name} ·{" "}
                        {item.period ?? "Periodo no disponible"}
                      </td>
                      <td>
                        <time dateTime={job.created_at}>
                          {personalDate(job.created_at)}
                        </time>
                      </td>
                      <td>
                        {statuses[job.status]}
                        {job.cancel_requested && " · Cancelación solicitada"}
                        {artifact && !valid && " · Descarga caducada"}
                        {job.error && (
                          <p>
                            {
                              new ApiError(
                                {
                                  validation_error: 400,
                                  conflict: 409,
                                  forbidden: 403,
                                  not_found: 404,
                                  service_unavailable: 503,
                                }[job.error.code],
                                job.error.code === "forbidden"
                                  ? "permission_denied"
                                  : job.error.code,
                              ).message
                            }
                          </p>
                        )}
                      </td>
                      <td>
                        {["queued", "running"].includes(job.status) ? (
                          <progress
                            aria-label={`Progreso de ${kinds[job.kind]} de ${item.master.name}`}
                            value={
                              job.progress.total && job.progress.total > 0
                                ? job.progress.completed
                                : undefined
                            }
                            max={job.progress.total || undefined}
                          />
                        ) : (
                          statuses[job.status]
                        )}
                      </td>
                      <td>
                        <div className="master-toolbar">
                          {target && (
                            <Link to={target}>
                              <UiIcon name="eye" />
                              Continuar en el documento
                            </Link>
                          )}
                          {job.status === "succeeded" && valid && (
                            <button
                              disabled={action.busy}
                              onClick={() =>
                                void action
                                  .run(async (ensureCurrent) => {
                                    try {
                                      const blob = await downloadOperationJob(
                                        job.id,
                                        setProgress,
                                        action.signal,
                                      );
                                      ensureCurrent();
                                      saveWorkbook(
                                        blob,
                                        item.purpose === "diagnostics"
                                          ? "observaciones.xlsx"
                                          : "maestra.xlsx",
                                      );
                                    } finally {
                                      setProgress(undefined);
                                    }
                                  })
                                  .catch(() => {})
                              }
                            >
                              <UiIcon name="download" />
                              Descargar
                            </button>
                          )}
                          {["queued", "running"].includes(job.status) &&
                            !job.cancel_requested && (
                              <button
                                className="secondary"
                                disabled={action.busy}
                                onClick={() =>
                                  void action
                                    .run(async (ensureCurrent) => {
                                      await operationJobsApi.cancel(
                                        job.id,
                                        action.signal,
                                      );
                                      ensureCurrent();
                                      loaded.reload();
                                    })
                                    .catch(() => {})
                                }
                              >
                                <UiIcon name="close" />
                                Cancelar operación
                              </button>
                            )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pagination
            page={filter.page}
            data={loaded.data}
            updating={loaded.busy}
            setPage={(page) => setFilter({ ...filter, page })}
          />
        </>
      )}
    </div>
  );
}
