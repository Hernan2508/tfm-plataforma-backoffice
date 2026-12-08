import { useEffect, useState } from "react";
import type { MasterGridController } from "./useMasterGridController";
import { diagnosticText, diagnosticSuggestion } from "./diagnosticText";
export function MasterGridDiagnostics({
  grid,
}: {
  grid: MasterGridController;
}) {
  const [target, setTarget] = useState<{ row: string; field?: string }>();
  const [message, setMessage] = useState("");
  const [open, setOpen] = useState(false);
  const entries = grid.displayRows.flatMap((row, index) =>
    (row.diagnostics ?? []).map((issue) => ({
      row,
      index,
      issue,
      field: issue.field_ids.find((id) =>
        grid.active.some((field) => field.id === id),
      ),
    })),
  );
  const columns = JSON.stringify(grid.columns.map((field) => field.id));
  useEffect(() => {
    if (!target) return;
    const cells = Array.from(
      grid.table.current?.querySelectorAll<HTMLElement>("td[data-row-id]") ??
        [],
    );
    const cell = cells.find(
      (node) =>
        node.dataset.rowId === target.row &&
        (!target.field || node.dataset.fieldId === target.field),
    );
    const button = cell?.querySelector<HTMLElement>(".master-cell");
    if (button) {
      button.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      button.focus({ preventScroll: true });
      setMessage(
        "Fila localizada en la página cargada. Tus cambios pendientes se conservan.",
      );
    } else
      setMessage(
        "La fila no está en la página cargada. Conserva los cambios antes de buscar en otra página.",
      );
    setTarget(undefined);
  }, [target, columns, grid.table]);
  if (!entries.length) return null;
  return (
    <details
      className="master-loaded-diagnostics"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Incidencias de la página cargada · {entries.length}</summary>
      <p>
        Diagnósticos de la última revisión del servidor. Guarda y revalida los
        cambios para actualizar su resultado; localizar una fila no guarda ni
        cambia de página.
      </p>
      {open && (
        <ul>
          {entries.map(({ row, index, issue, field }, number) => (
            <li key={`${row.id}:${issue.code}:${number}`}>
              <span>
                Fila {grid.rowNumber(row, index)} ·{" "}
                {field
                  ? grid.active.find((item) => item.id === field)?.label
                  : "Incidencia de fila, sin campo individual"}{" "}
                · {diagnosticText(issue.code)}
              </span>
              <p>{diagnosticSuggestion(issue.code)}</p>
              <button
                className="secondary"
                disabled={grid.busy || grid.saving || grid.uncertain}
                onClick={() => {
                  grid.setEdit(undefined);
                  if (field)
                    grid.sheet.update({
                      hidden: grid.hidden.filter((id) => id !== field),
                    });
                  setTarget({ row: row.id, field });
                }}
              >
                Localizar fila {grid.rowNumber(row, index)}
              </button>
            </li>
          ))}
        </ul>
      )}
      <p role="status">{message}</p>
    </details>
  );
}
