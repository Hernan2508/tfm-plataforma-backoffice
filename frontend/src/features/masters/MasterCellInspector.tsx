import { useEffect, useRef, useState } from "react";
import { UiIcon } from "../../shared/ui/UiIcon";
import { protectedField } from "./gridTypes";
import type { MasterGridController } from "./useMasterGridController";
export function MasterCellInspector({ grid }: { grid: MasterGridController }) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const row = grid.displayRows[grid.focus.row];
  const field = grid.columns[grid.focus.column];
  const editable = grid.editable && field && !protectedField(field);
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  return (
    <div className="master-cell-inspector">
      <button
        type="button"
        className="secondary master-compact-action"
        aria-label={editable ? "Editor de celda" : "Ver celda"}
        title={editable ? "Editor de celda" : "Ver celda"}
        disabled={!row || !field || grid.saving || grid.uncertain || grid.busy}
        onClick={() => {
          grid.buffer.endEdit();
          if (!open) grid.buffer.beginEdit();
          setOpen((value) => !value);
        }}
      >
        <UiIcon name={editable ? "edit" : "eye"} />
        <span className="master-action-label">
          {editable ? "Editor de celda" : "Ver celda"}
        </span>
      </button>
      {open && row && field && (
        <section aria-label={`Contenido de ${field.label}`}>
          <label>
            {field.label} · Fila {grid.rowNumber(row, grid.focus.row)}
            <textarea
              ref={input}
              aria-label={`Contenido completo de ${field.label}`}
              readOnly={!editable}
              disabled={grid.saving || grid.busy || grid.uncertain}
              value={row.values[field.id] ?? ""}
              spellCheck={false}
              onChange={(event) => {
                if (!grid.buffer.setValue(row.id, field.id, event.target.value))
                  grid.setError(
                    "El lote admite hasta 500 filas modificadas o nuevas.",
                  );
              }}
            />
          </label>
          {editable && (
            <p className="muted">
              La edición se añade al lote pendiente. Guardar cambios envía el
              lote completo.
            </p>
          )}
          <div className="master-toolbar">
            <button
              type="button"
              className="secondary"
              disabled={grid.saving || grid.busy || grid.uncertain}
              onClick={() => {
                grid.buffer.endEdit();
                setOpen(false);
                grid.focusCell(grid.focus.row, grid.focus.column);
              }}
            >
              <UiIcon name="check" />
              {editable ? "Aplicar al lote" : "Cerrar celda"}
            </button>
            {editable && (
              <button
                type="button"
                className="secondary"
                disabled={grid.saving || grid.busy || grid.uncertain}
                onClick={() => {
                  grid.buffer.endEdit(true);
                  setOpen(false);
                  grid.focusCell(grid.focus.row, grid.focus.column);
                }}
              >
                <UiIcon name="close" />
                Cancelar edición de celda
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
