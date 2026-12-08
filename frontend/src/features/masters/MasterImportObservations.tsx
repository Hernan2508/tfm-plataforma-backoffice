import { useLayoutEffect, useState } from "react";
import type { components } from "../../contract";
import { useLoad } from "../../shared/hooks/useLoad";
import { LoadState, Pagination } from "../../shared/ui/feedback";
import { mastersApi } from "./api";
import type { ImportPreview } from "./model";
import { dailyDateGuidance, importGuidance } from "./importGuidance";
type Observation = components["schemas"]["MasterImportObservation"];
const labels = {
  duplicate_key: "Clave duplicada",
  duplicate_dni: "DNI repetido",
  duplicate_row: "Fila idéntica",
  period_mismatch: "Periodo diferente",
  blank_value: "Valor vacío",
  required_key_blank: "Campo clave obligatorio",
  required_field_blank: "Campo obligatorio sin completar",
};
export function MasterImportObservations({
  masterId,
  draftId,
  preview,
  disabled,
  canExport,
  onJump,
  onReport,
  onAccessLost,
}: {
  masterId: string;
  draftId: string;
  preview: ImportPreview;
  disabled: boolean;
  canExport: boolean;
  onJump: (observation: Observation) => void;
  onReport: () => void;
  onAccessLost?: () => void;
}) {
  const daily = preview.schema.fields.some(
    (field) => field.is_period && field.source_name === "Fecha",
  );
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [severity, setSeverity] = useState<"all" | "error" | "warning">("all");
  const loaded = useLoad(
    JSON.stringify([
      "import-observations",
      masterId,
      draftId,
      preview.id,
      preview.revision,
      preview.draft_revision,
      page,
      severity,
      open,
    ]),
    (signal) =>
      open
        ? mastersApi.importDiagnostics(
            masterId,
            draftId,
            preview.id,
            preview.revision,
            preview.draft_revision,
            page,
            severity,
            signal,
          )
        : Promise.resolve(undefined),
  );
  const valid =
    loaded.data?.revision === preview.revision &&
    loaded.data.draft_revision === preview.draft_revision &&
    loaded.data.schema_id === preview.schema.id;
  useLayoutEffect(() => {
    if ([401, 403, 404].includes(loaded.status ?? 0)) onAccessLost?.();
  }, [loaded.status, onAccessLost]);
  return (
    <details
      className="card"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Observaciones completas por fila y columna</summary>
      {open && (
        <>
          <p>
            Esta lista recorre todas las observaciones de la revisión. La fila
            de origen y la posición en la previsualización son referencias
            distintas.
          </p>
          <label>
            Gravedad
            <select
              value={severity}
              disabled={disabled || loaded.busy}
              onChange={(event) => {
                setSeverity(event.target.value as typeof severity);
                setPage(1);
              }}
            >
              <option value="all">Todas</option>
              <option value="error">Errores</option>
              <option value="warning">Avisos</option>
            </select>
          </label>
          <LoadState
            busy={loaded.busy}
            error={
              loaded.error ||
              (loaded.data && !valid
                ? "La revisión cambió. Actualiza la lectura antes de navegar."
                : "")
            }
          />
          <div className="master-toolbar">
            <button
              className="secondary"
              disabled={disabled || loaded.busy}
              onClick={loaded.reload}
            >
              Actualizar observaciones
            </button>
            {canExport && (
              <button
                className="secondary"
                disabled={disabled}
                onClick={onReport}
              >
                Descargar informe completo de observaciones
              </button>
            )}
            {valid && loaded.data?.first_issue && (
              <button
                className="secondary"
                disabled={disabled || loaded.busy}
                onClick={() => onJump(loaded.data!.first_issue!)}
              >
                Ir a la primera observación
              </button>
            )}
          </div>
          {valid && loaded.data && !loaded.error && (
            <>
              <div className="table-scroll">
                <table>
                  <caption>
                    {loaded.data.count} observaciones en esta revisión
                  </caption>
                  <thead>
                    <tr>
                      <th>Observación</th>
                      <th>Cómo revisarla</th>
                      <th>Posición en previsualización</th>
                      <th>Fila de origen</th>
                      <th>Columna</th>
                      <th>Navegar</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loaded.data.results.map((item, index) => (
                      <tr
                        key={`${item.row_id}:${item.field_id}:${item.code}:${index}`}
                      >
                        <td>
                          {daily && item.code === "period_mismatch"
                            ? "Fecha incorrecta"
                            : labels[item.code]}{" "}
                          · {item.severity === "error" ? "Error" : "Aviso"}
                        </td>
                        <td className="import-correction-hint">
                          {daily && item.code === "period_mismatch"
                            ? dailyDateGuidance
                            : importGuidance[item.code]}
                        </td>
                        <td>{item.row_position}</td>
                        <td>
                          {item.source_row_number ??
                            "Sin fila física de origen"}
                        </td>
                        <td>
                          {preview.schema.fields.find(
                            (field) => field.id === item.field_id,
                          )?.label ?? "Fila completa"}
                          {item.column_number !== null &&
                            ` · Columna ${item.column_number}`}
                        </td>
                        <td>
                          <button
                            className="secondary"
                            disabled={disabled || loaded.busy}
                            onClick={() => onJump(item)}
                          >
                            Ir a la fila {item.row_position}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination
                page={page}
                data={loaded.data}
                updating={loaded.busy || disabled}
                setPage={setPage}
              />
            </>
          )}
        </>
      )}
    </details>
  );
}
