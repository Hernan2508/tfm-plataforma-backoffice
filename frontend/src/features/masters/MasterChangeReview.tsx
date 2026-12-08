import { useState, type RefObject } from "react";
import type { MasterGridController } from "./useMasterGridController";
import { UiIcon } from "../../shared/ui/UiIcon";
export function MasterChangeReview({
  grid,
  open,
  onOpenChange,
  reviewRef,
  id,
}: {
  grid: MasterGridController;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reviewRef: RefObject<HTMLDetailsElement | null>;
  id: string;
}) {
  const [page, setPage] = useState(1);
  const { changes, fields, baselineRows, buffer } = grid;
  if (!buffer.dirty) return null;
  const pending = [
    ...changes.updates.map((row) => ({ ...row, added: false })),
    ...changes.creates.map((row) => ({ ...row, added: true })),
  ];
  const count = pending.reduce(
    (total, row) => total + Object.keys(row.values).length,
    0,
  );
  const pages = Math.max(1, Math.ceil(count / 50));
  const current = Math.min(page, pages);
  const before = new Map(
    baselineRows.map((row, index) => [row.id, { row, index }]),
  );
  const text = (value: string | null | undefined) =>
    value === null
      ? "Nulo"
      : value === undefined
        ? "Sin valor"
        : value === ""
          ? "Vacío"
          : value;
  const cells = open
    ? pending
        .flatMap((row) =>
          Object.entries(row.values).map(([id, after]) => ({ row, id, after })),
        )
        .slice((current - 1) * 50, current * 50)
    : [];
  return (
    <details
      ref={reviewRef}
      id={id}
      className="master-change-review"
      open={open}
      onToggle={(event) => onOpenChange(event.currentTarget.open)}
    >
      <summary>
        <UiIcon name="audit" />
        Revisar antes de guardar · {changes.updates.length} filas modificadas ·{" "}
        {changes.creates.length} nuevas
        {" · "}
        {grid.changeSummary.columns.length} columnas
      </summary>
      {open && (
        <>
          <p>
            Revisión local de la página cargada: distingue nulo, vacío y sin
            valor. Se envían solo al pulsar Guardar cambios.
          </p>
          <p className="muted">
            Columnas afectadas:{" "}
            {grid.changeSummary.columns
              .map(
                (id) =>
                  fields.find((field) => field.id === id)?.label ??
                  "Campo no disponible",
              )
              .join(", ")}
            .
          </p>
          <div className="master-change-review-scroll">
            <table>
              <thead>
                <tr>
                  <th>Acción</th>
                  <th>Fila</th>
                  <th>Campo</th>
                  <th>Antes</th>
                  <th>Después</th>
                </tr>
              </thead>
              <tbody>
                {cells.map(({ row, id, after }) => (
                  <tr key={`${row.id}:${id}`}>
                    <td>{row.added ? "Agregar fila" : "Modificar celda"}</td>
                    <td>
                      {row.added
                        ? "Nueva"
                        : (before.get(row.id)?.index ?? 0) + 1 + grid.offset}
                    </td>
                    <td>
                      <button
                        className="secondary"
                        type="button"
                        disabled={
                          grid.busy ||
                          grid.saving ||
                          grid.uncertain ||
                          !grid.displayRows.some(
                            (item) => item.id === row.id,
                          ) ||
                          !grid.columns.some((field) => field.id === id)
                        }
                        aria-label={`Ir a ${fields.find((field) => field.id === id)?.label ?? "campo"}, fila ${row.added ? "nueva" : (before.get(row.id)?.index ?? 0) + 1 + grid.offset}`}
                        onClick={() => {
                          const rowIndex = grid.displayRows.findIndex(
                            (item) => item.id === row.id,
                          );
                          const columnIndex = grid.columns.findIndex(
                            (field) => field.id === id,
                          );
                          if (rowIndex < 0 || columnIndex < 0) return;
                          onOpenChange(false);
                          grid.focusCell(rowIndex, columnIndex);
                        }}
                      >
                        {fields.find((field) => field.id === id)?.label ??
                          "Campo"}
                      </button>
                    </td>
                    <td>
                      {row.added
                        ? "No existía"
                        : text(before.get(row.id)?.row.values[id])}
                    </td>
                    <td className="review-proposed-value">
                      <strong>{text(after)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <nav aria-label="Páginas de revisión local">
            <button
              className="secondary"
              disabled={current <= 1}
              onClick={() => setPage(current - 1)}
            >
              Anterior
            </button>
            <span>
              Página {current} de {pages} · {count} celdas
            </span>
            <button
              className="secondary"
              disabled={current >= pages}
              onClick={() => setPage(current + 1)}
            >
              Siguiente
            </button>
          </nav>
        </>
      )}
    </details>
  );
}
