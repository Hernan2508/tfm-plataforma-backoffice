import { useEffect, useRef, useState } from "react";
import type { components } from "../../contract";
import { ApiError, errorOf } from "../../shared/api/accessClient";
import { mastersApi } from "./api";
import { MasterDialog } from "./MasterDialog";
import type { MasterGridController } from "./useMasterGridController";
import { ActionBar } from "../../shared/ui/ActionBar";
type Preview = components["schemas"]["MasterConflictPreview"];
type Context = components["schemas"]["MasterConflictContext"];
const rowStates = {
  present: "Existente",
  deleted: "Retirada",
  new_id_collision: "Identificador ocupado",
  new: "Nueva",
};
const fieldStates = {
  active: "Activo",
  retired: "Retirado",
  missing: "No disponible",
  protected: "Protegido",
};
const text = (value: string | null) =>
  value === null ? "Nulo" : value === "" ? "Cadena vacía" : value;
export function MasterConflictComparison({
  grid,
  masterId,
  context,
  onAccessLost,
}: {
  grid: MasterGridController;
  masterId: string;
  context: Context;
  onAccessLost?: () => void;
}) {
  const [differencesOnly, setDifferencesOnly] = useState(false);
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<Preview>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  const opener = useRef<HTMLButtonElement>(null);
  const [page, setPage] = useState(1);
  useEffect(() => () => pending.current?.abort(), []);
  async function compare() {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setOpen(true);
    setBusy(true);
    setResult(undefined);
    setError("");
    setPage(1);
    const changes = [
      ...grid.changes.updates.map((row) => ({
        ...row,
        action: "update" as const,
      })),
      ...grid.changes.creates.map((row) => ({
        ...row,
        action: "create" as const,
      })),
    ].map((row) => ({
      row_id: row.id,
      action: row.action,
      cells: Object.entries(row.values).map(([field_id, proposed]) => ({
        field_id,
        proposed,
        base:
          grid.baselineRows.find((item) => item.id === row.id)?.values[
            field_id
          ] ?? null,
      })),
    }));
    try {
      const value = await mastersApi.previewConflicts(
        masterId,
        { context, changes },
        controller.signal,
      );
      if (!controller.signal.aborted) setResult(value);
    } catch (failure) {
      if (controller.signal.aborted) return;
      setResult(undefined);
      if (
        failure instanceof ApiError &&
        [401, 403, 404].includes(failure.status) &&
        failure.code !== "csrf_failed"
      ) {
        setOpen(false);
        onAccessLost?.();
        return;
      }
      setError(
        failure instanceof ApiError && failure.status === 413
          ? "La comparación completa supera el límite permitido. Tus cambios locales se conservan; no se mostrará una comparación parcial."
          : errorOf(failure),
      );
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  const allCells =
    result?.rows.flatMap((row) => row.cells.map((cell) => ({ row, cell }))) ??
    [];
  const changed = allCells.filter(
    ({ row, cell }) =>
      row.state !== "present" ||
      cell.field_state !== "active" ||
      cell.current !== cell.base,
  );
  const cells = differencesOnly ? changed : allCells;
  return (
    <>
      <button
        ref={opener}
        className="secondary"
        disabled={busy || grid.saving}
        onClick={() => void compare()}
      >
        Comparar con servidor
      </button>
      {open && (
        <MasterDialog
          restoreFocus={opener}
          title="Comparación del conflicto"
          className="master-conflict-comparison"
          onClose={() => {
            pending.current?.abort();
            setBusy(false);
            setOpen(false);
            setResult(undefined);
          }}
        >
          <p>
            Compara la copia que estabas editando con el estado actual. Tus
            cambios siguen pendientes; esta consulta no los guarda.
          </p>
          {busy && <p role="status">Consultando el estado actual…</p>}
          {error && (
            <>
              <p role="alert">{error}</p>
              <button
                className="secondary"
                disabled={busy}
                onClick={() => void compare()}
              >
                Reintentar comparación
              </button>
            </>
          )}
          {result && (
            <>
              <ActionBar label="Opciones de comparación">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={differencesOnly}
                    onChange={(event) => {
                      setDifferencesOnly(event.target.checked);
                      setPage(1);
                    }}
                  />
                  Solo cambios en el servidor ({changed.length})
                </label>
              </ActionBar>
              <p className="muted">
                Primero revisa lo que cambió en el servidor. Cierra esta
                comparación para ajustar tu propuesta; ningún valor se
                sobrescribe automáticamente.
              </p>
              <p>
                Revisión actual {result.current_revision} · Borrador{" "}
                {result.current_draft_revision}
              </p>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Fila de la copia local</th>
                      <th>Campo</th>
                      <th>Referencia local</th>
                      <th>Servidor actual</th>
                      <th>Propuesta local</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cells
                      .slice((page - 1) * 50, page * 50)
                      .map(({ row, cell }) => (
                        <tr key={`${row.row_id}:${cell.field_id}`}>
                          <td>
                            {grid.changes.creates.some(
                              (item) => item.id === row.row_id,
                            )
                              ? "Fila nueva"
                              : grid.baselineRows.some(
                                    (item) => item.id === row.row_id,
                                  )
                                ? `Fila ${grid.baselineRows.findIndex((item) => item.id === row.row_id) + grid.offset + 1}`
                                : "Fila local no disponible"}{" "}
                            · {rowStates[row.state]}
                          </td>
                          <td>
                            {result.schema.fields.find(
                              (field) => field.id === cell.field_id,
                            )?.label ?? "Campo no disponible"}{" "}
                            · {fieldStates[cell.field_state]}
                          </td>
                          <td>{text(cell.base)}</td>
                          <td
                            className={
                              cell.current !== cell.base
                                ? "review-proposed-value"
                                : undefined
                            }
                          >
                            {cell.current !== cell.base && (
                              <small>Cambió en servidor · </small>
                            )}
                            {text(cell.current)}
                          </td>
                          <td>
                            <strong>{text(cell.proposed)}</strong>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
              <nav aria-label="Páginas de comparación">
                <button
                  className="secondary"
                  disabled={page <= 1}
                  onClick={() => setPage(page - 1)}
                >
                  Anterior
                </button>
                <span>
                  Página {page} de {Math.max(1, Math.ceil(cells.length / 50))}
                </span>
                <button
                  className="secondary"
                  disabled={page * 50 >= cells.length}
                  onClick={() => setPage(page + 1)}
                >
                  Siguiente
                </button>
              </nav>
            </>
          )}
          <button
            className="secondary"
            onClick={() => {
              pending.current?.abort();
              setBusy(false);
              setOpen(false);
              setResult(undefined);
            }}
          >
            Cerrar comparación
          </button>
        </MasterDialog>
      )}
    </>
  );
}
