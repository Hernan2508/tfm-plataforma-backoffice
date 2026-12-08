import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "../../shared/api/accessClient";
import { useLoad } from "../../shared/hooks/useLoad";
import { LoadState, Notice } from "../../shared/ui/feedback";
import { UiIcon } from "../../shared/ui/UiIcon";
import {
  classify,
  downloadBatch,
  failureMessage,
  generate,
  type Batch,
  type BatchRequest,
  type Load,
} from "./client";
import { saveWorkloadFile } from "./download";
import { WorkloadClassificationSummary } from "./WorkloadClassificationSummary";
import { recordCount, workloadDate } from "./workloadFormatting";

export function WorkloadLoadFiles({ summary }: { summary: Load }) {
  const [open, setOpen] = useState(false);
  const current = useLoad(
    JSON.stringify([
      "workload-classification",
      summary.id,
      open,
      api.sessionGeneration(),
    ]),
    (signal) =>
      open ? classify(summary.id, signal) : Promise.resolve(undefined),
  );
  const [downloading, setDownloading] = useState<string>();
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [refreshRequired, setRefreshRequired] = useState(false);
  const attempt = useRef<BatchRequest | undefined>(undefined);
  const resolved = useRef<Batch | undefined>(undefined);
  const pendingGroup = useRef<string | undefined>(undefined);
  const lock = useRef(false);
  const cancellation = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    cancellation.current = controller;
    return () => controller.abort();
  }, []);

  async function download(group?: string) {
    const value = current.data;
    if (
      lock.current ||
      !value?.source ||
      !value.can_generate ||
      value.reason ||
      current.busy ||
      refreshRequired
    )
      return;
    if (
      !uncertain &&
      attempt.current &&
      JSON.stringify(attempt.current.source) !== JSON.stringify(value.source)
    ) {
      attempt.current = undefined;
      resolved.current = undefined;
    }
    lock.current = true;
    setDownloading(group ?? "zip");
    setError("");
    pendingGroup.current = group;
    const generation = api.sessionGeneration();
    const signal = cancellation.current.signal;
    const body = attempt.current ?? {
      load_id: summary.id,
      source: value.source,
    };
    attempt.current = body;
    let registering = !resolved.current;
    try {
      const batch = resolved.current ?? (await generate(body, signal)).batch;
      if (signal.aborted || generation !== api.sessionGeneration()) return;
      resolved.current = batch;
      registering = false;
      setUncertain(false);
      if (!batch.download_allowed) {
        setError("La descarga requiere permiso de exportación vigente.");
        setRefreshRequired(true);
        return;
      }
      const file = group
        ? batch.groups.find((item) => item.id === group)
        : undefined;
      if (group && !file) {
        setError("El cruce cambió. Actualiza la consulta antes de descargar.");
        setRefreshRequired(true);
        return;
      }
      const blob = await downloadBatch(batch.id, group, signal);
      if (signal.aborted || generation !== api.sessionGeneration()) return;
      saveWorkloadFile(
        blob,
        file?.filename ?? `cargas-trabajo-${batch.id}.zip`,
      );
    } catch (failure) {
      if (signal.aborted || generation !== api.sessionGeneration()) return;
      if (
        registering &&
        failure instanceof ApiError &&
        (failure.transport || failure.status >= 500)
      ) {
        setUncertain(true);
      } else {
        setError(failureMessage(failure));
        if (
          failure instanceof ApiError &&
          [401, 403, 404, 409].includes(failure.status)
        )
          setRefreshRequired(true);
      }
    } finally {
      if (!signal.aborted && generation === api.sessionGeneration()) {
        lock.current = false;
        setDownloading(undefined);
      }
    }
  }
  function refresh() {
    attempt.current = undefined;
    resolved.current = undefined;
    setError("");
    setUncertain(false);
    setRefreshRequired(false);
    current.reload();
  }
  const value = current.data;
  const canDownload = value?.can_generate && !refreshRequired && !uncertain;
  return (
    <details
      className="workload-batch"
      onToggle={(event) => {
        if (event.target === event.currentTarget)
          setOpen(event.currentTarget.open);
      }}
    >
      <summary
        aria-label={`${summary.filename} · ${workloadDate(summary.created_at)}`}
      >
        <span className="workload-group-icon">
          <UiIcon name="file" />
        </span>
        <span className="workload-batch-name">
          <strong>{summary.filename}</strong>
          <small>{workloadDate(summary.created_at, true)}</small>
        </span>
        <span className="workload-count">
          {recordCount(
            Object.values(summary.counts).reduce(
              (total, count) => total + count,
              0,
            ),
          )}{" "}
          registros incorporados
        </span>
        <span className="workload-chevron" aria-hidden="true">
          <UiIcon name="chevron" />
        </span>
      </summary>
      <div className="workload-batch-body">
        <LoadState busy={current.busy} error={current.error} />
        {value?.reason && <Notice message={value.reason} />}
        {value?.source && !value.reason && (
          <>
            <WorkloadClassificationSummary
              counts={value.counts}
              eligible={value.eligible_count}
              source={value.source}
            />
            <div className="workload-batch-tools">
              <p>
                {recordCount(value.eligible_count)} recepcionados COM ·{" "}
                {recordCount(value.groups.length)}{" "}
                {value.groups.length === 1 ? "back" : "backs"}
              </p>
              {canDownload ? (
                <button
                  disabled={!!downloading}
                  onClick={() => void download()}
                >
                  <UiIcon name="download" />
                  {downloading === "zip"
                    ? "Obteniendo ZIP…"
                    : "Descargar todos los CSV"}
                </button>
              ) : !value.can_generate && value.eligible_count > 0 ? (
                <span className="pretemporal-note">
                  La descarga requiere permiso de exportación vigente.
                </span>
              ) : null}
            </div>
            <Notice error message={error} />
            {uncertain && (
              <>
                <Notice message="No recibimos la confirmación para descargar. Puedes reintentar la misma descarga; recuperaremos el resultado existente si ya está disponible." />
                <button
                  className="secondary"
                  disabled={!!downloading}
                  onClick={() => void download(pendingGroup.current)}
                >
                  <UiIcon name="undo" />
                  Reintentar descarga
                </button>
              </>
            )}
            {value.groups.length === 0 && (
              <p className="pretemporal-empty">
                No hay recepcionados COM disponibles para descargar en esta
                carga.
              </p>
            )}
            {value.groups.map((group) => (
              <details className="workload-back" key={group.id}>
                <summary aria-label={group.name}>
                  <span className="workload-group-icon">
                    <UiIcon name="layers" />
                  </span>
                  <span className="workload-back-name">{group.name}</span>
                  <span className="workload-count">
                    {recordCount(group.record_count)} registros
                  </span>
                  <span className="workload-chevron" aria-hidden="true">
                    <UiIcon name="chevron" />
                  </span>
                </summary>
                <div
                  className="pretemporal-table workload-file-table"
                  role="region"
                  aria-label={`Archivos de ${group.name}`}
                  tabIndex={0}
                >
                  <table aria-label={`Archivos de ${group.name}`}>
                    <thead>
                      <tr>
                        <th>Quiebre / Back</th>
                        <th>Archivo CSV</th>
                        <th>Registros</th>
                        <th>Acciones</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>{group.name}</td>
                        <td>{group.filename}</td>
                        <td>{recordCount(group.record_count)}</td>
                        <td>
                          {canDownload ? (
                            <button
                              className="secondary"
                              disabled={!!downloading}
                              aria-label={`Descargar CSV de ${group.name}`}
                              onClick={() => void download(group.id)}
                            >
                              <UiIcon name="download" />
                              {downloading === group.id
                                ? "Descargando…"
                                : "Descargar CSV"}
                            </button>
                          ) : (
                            "Descarga no disponible"
                          )}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </details>
            ))}
          </>
        )}
        {(current.error || value?.reason || refreshRequired) && (
          <button
            className="secondary"
            disabled={!!downloading}
            onClick={refresh}
          >
            <UiIcon name="undo" />
            Actualizar cruce
          </button>
        )}
      </div>
    </details>
  );
}
