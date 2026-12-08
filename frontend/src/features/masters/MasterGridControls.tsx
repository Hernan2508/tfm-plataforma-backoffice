import { UiIcon } from "../../shared/ui/UiIcon";
import type { MasterGridController } from "./useMasterGridController";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { MasterPendingCopy } from "./MasterPendingCopy";
export function MasterGridControls({
  grid,
  onReview,
  reviewId,
  reviewOpen,
  onDictionary,
  options,
  expand,
  inspector,
}: {
  grid: MasterGridController;
  onReview: () => void;
  reviewId: string;
  reviewOpen: boolean;
  onDictionary: () => void;
  options?: ReactNode;
  expand?: ReactNode;
  inspector?: ReactNode;
}) {
  const controls = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = controls.current;
    const sheet = node?.closest<HTMLElement>(".master-sheet");
    if (!node || !sheet) return;
    const measure = () =>
      sheet.style.setProperty(
        "--master-toolbar-height",
        `${node.getBoundingClientRect().height}px`,
      );
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, []);
  const {
    buffer,
    hidden,
    setColumnVisible,
    edit,
    setEdit,
    saving,
    error,
    setError,
    conflict,
    setConflict,
    uncertain,
    active,
    first,
    columns,
    editable,
    copyText,
    save,
    readOnly,
    busy,
    filters,
  } = grid;
  const daily = active.some(
    (field) => field.is_period && field.source_name === "Fecha",
  );
  return (
    <>
      <div className="master-inline-feedback" role="alert">
        {error}
      </div>
      <div
        ref={controls}
        className="master-sheet-edit-controls"
        role="group"
        aria-label="Controles de edición"
      >
        <span
          role="status"
          className="master-save-status"
          key={saving ? "saving" : buffer.dirty ? "pending" : "ready"}
        >
          {readOnly
            ? "Versión de solo lectura"
            : buffer.dirty
              ? `${buffer.cells} celdas editadas · ${buffer.added} filas nuevas`
              : "Sin cambios pendientes"}
        </span>
        {expand}
        {editable && (
          <>
            <button
              disabled={
                !buffer.canUndo || saving || busy || uncertain || conflict
              }
              aria-label="Deshacer"
              title="Deshacer"
              className="secondary master-compact-action"
              onClick={grid.undo}
            >
              <UiIcon name="undo" />
              <span className="master-action-label">Deshacer</span>
            </button>
            <button
              disabled={
                !buffer.canRedo || saving || busy || uncertain || conflict
              }
              aria-label="Rehacer"
              title="Rehacer"
              className="secondary master-compact-action"
              onClick={grid.redo}
            >
              <UiIcon name="redo" />
              <span className="master-action-label">Rehacer</span>
            </button>
            <button
              disabled={!buffer.dirty || saving || busy || conflict}
              className="master-save-action"
              aria-busy={saving}
              aria-label={uncertain ? "Reintentar guardado" : "Guardar cambios"}
              title={
                saving
                  ? "Guardando cambios…"
                  : uncertain
                    ? "Reintentar guardado"
                    : "Guardar cambios"
              }
              onClick={() => void save()}
            >
              <UiIcon
                key={saving ? "saving" : "ready"}
                name={saving ? "clock" : "check"}
              />
              <span className="master-action-label">
                {uncertain ? "Reintentar guardado" : "Guardar cambios"}
              </span>
              <span className="master-action-short" aria-hidden="true">
                {uncertain ? "Reintentar" : "Guardar"}
              </span>
            </button>
          </>
        )}
        <details
          className="master-sheet-options"
          onKeyDown={(event) => {
            if (event.key === "Escape" && event.currentTarget.open) {
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.open = false;
              event.currentTarget.querySelector("summary")?.focus();
            }
          }}
        >
          <summary aria-label="Opciones de hoja">
            <UiIcon name="settings" />
            <span className="master-action-label">Opciones de hoja</span>
            <span className="master-action-short" aria-hidden="true">
              Opciones
            </span>
          </summary>
          <div className="master-sheet-options-panel">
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
              Cerrar opciones de hoja
            </button>
            {inspector}
            {editable && (
              <div className="master-sheet-aux-actions">
                <button
                  className="secondary"
                  aria-label="Revisar cambios"
                  aria-describedby={`${reviewId}-counts`}
                  title={`${grid.changeSummary.rows} filas · ${grid.changeSummary.columns.length} columnas con cambios`}
                  disabled={!buffer.dirty || saving || busy}
                  aria-controls={buffer.dirty ? reviewId : undefined}
                  aria-expanded={buffer.dirty && reviewOpen}
                  onClick={(event) => {
                    const panel = event.currentTarget.closest("details");
                    if (panel) panel.open = false;
                    onReview();
                  }}
                >
                  <UiIcon name="audit" />
                  Revisar cambios
                  <span id={`${reviewId}-counts`}>
                    {" "}
                    · {grid.changeSummary.rows} filas ·{" "}
                    {grid.changeSummary.columns.length} columnas
                  </span>
                </button>
                <button
                  className="secondary"
                  disabled={!buffer.dirty || saving || busy || uncertain}
                  onClick={() => {
                    buffer.reset();
                    setEdit(undefined);
                    setError("");
                    setConflict(false);
                  }}
                >
                  <UiIcon name="close" />
                  Descartar cambios
                </button>
              </div>
            )}
            {editable && buffer.dirty && (
              <p className="muted">
                Los cambios siguen en esta pantalla. Guarda o descarta antes de
                cambiar de página, filtrar, importar o publicar.
              </p>
            )}
            {buffer.dirty && (
              <details
                className="master-pending-copy"
                open={conflict || undefined}
              >
                <summary>Revisar y copiar cambios pendientes</summary>
                <MasterPendingCopy text={copyText} />
              </details>
            )}
            {options}
            <div className="master-grid-tools">
              <span>
                {readOnly
                  ? "Solo lectura"
                  : "Un clic selecciona; las flechas navegan. Escribe para reemplazar; Enter, F2 o doble clic para editar. Tab avanza, Enter baja y Escape revierte la celda."}
              </span>
              <details>
                <summary>
                  <UiIcon name="settings" />
                  Gestionar columnas ({columns.length}/{active.length} visibles)
                </summary>
                <div className="master-column-picker">
                  <button className="secondary" onClick={onDictionary}>
                    <UiIcon name="file" />
                    Consultar diccionario
                  </button>
                  <button
                    type="button"
                    className="secondary master-column-picker-close"
                    onClick={(event) => {
                      const details = event.currentTarget.closest("details");
                      if (details) {
                        details.open = false;
                        details
                          .querySelector<HTMLElement>("summary")
                          ?.focus({ preventScroll: true });
                      }
                    }}
                  >
                    <UiIcon name="close" />
                    Cerrar columnas
                  </button>
                  <p>
                    Ocultar una columna solo cambia esta pantalla. No retira su
                    estructura ni sus valores históricos. La columna{" "}
                    {first?.label} permanece visible{" "}
                    {first?.is_key ? "por ser clave" : "como primera columna"}.
                    Puedes fijar o desfijar su posición en «Orden y columnas
                    fijas».
                  </p>
                  {active.map((field) => (
                    <label key={field.id}>
                      <input
                        type="checkbox"
                        checked={
                          field.id === first?.id ||
                          !!filters[field.id] ||
                          !!grid.facets?.filters[field.id] ||
                          !hidden.includes(field.id)
                        }
                        disabled={
                          field.id === first?.id ||
                          !!filters[field.id] ||
                          !!grid.facets?.filters[field.id] ||
                          !!edit ||
                          saving ||
                          buffer.dirty
                        }
                        onChange={(event) =>
                          setColumnVisible(field.id, event.target.checked)
                        }
                      />
                      <span>
                        {field.label}
                        {field.id === first?.id ? " · Siempre visible" : ""}
                        {filters[field.id]
                          ? " · Filtrada: limpia el filtro de la cabecera para ocultarla"
                          : ""}
                      </span>
                    </label>
                  ))}
                </div>
              </details>
            </div>
            <p className="master-cell-legend">
              <UiIcon name="edit" />
              Editable con tus permisos · <UiIcon name="lock" />
              {daily ? "Fecha protegida" : "Periodo protegido"} · Las
              incidencias indican el último resultado del servidor.
            </p>
          </div>
        </details>
      </div>
      {conflict && (
        <p role="alert">
          El servidor no aceptó el envío por un conflicto. Tus cambios locales
          se conservan. Cópialos para revisarlos; después descarta y actualiza
          la lectura. No se reintentará el guardado automáticamente.
        </p>
      )}
      {uncertain && (
        <p role="alert">
          No se ha confirmado el resultado del guardado. Reintenta el mismo
          envío antes de seguir editando; se conservará su identificador para
          evitar duplicados.
        </p>
      )}
    </>
  );
}
