import { UiIcon } from "../../shared/ui/UiIcon";
import { MasterCellInspector } from "./MasterCellInspector";
import { MasterQueryChips } from "./MasterQueryChips";
import { errorOf } from "../../shared/api/accessClient";
import { MasterDialog } from "./MasterDialog";
import { MasterGridControls } from "./MasterGridControls";
import { MasterGridTable } from "./MasterGridTable";
import {
  useMasterGridController,
  type MasterGridOptions,
} from "./useMasterGridController";
import "./masters.css";
import "./sheetEnhancements.css";
import { useEffect, useId, useRef, useState } from "react";
import { MasterSheetTools } from "./MasterSheetTools";
import { MasterChangeReview } from "./MasterChangeReview";
import { MasterGridDiagnostics } from "./MasterGridDiagnostics";
import { MasterFieldDictionary } from "./MasterFieldDictionary";
import { MasterConflictComparison } from "./MasterConflictComparison";
export function MasterGrid(props: MasterGridOptions) {
  const grid = useMasterGridController(props);
  const [reviewOpen, setReviewOpen] = useState(false);
  const reviewRef = useRef<HTMLDetailsElement>(null);
  const reviewId = useId();
  const [dictionary, setDictionary] = useState<{ field?: string }>();
  const [expanded, setExpanded] = useState(false);
  const region = useRef<HTMLElement>(null);
  const expansionTrigger = useRef<HTMLButtonElement>(null);
  const located = useRef<MasterGridOptions["locateTarget"]>(undefined);
  useEffect(() => {
    const target = props.locateTarget;
    if (!target || located.current === target || grid.busy || grid.buffer.dirty)
      return;
    const row = grid.displayRows.findIndex((item) => item.id === target.rowId);
    if (row < 0) return;
    const column = target.fieldId
      ? grid.columns.findIndex((field) => field.id === target.fieldId)
      : 0;
    if (
      column < 0 &&
      target.fieldId &&
      grid.fields.some((field) => field.id === target.fieldId && !field.retired)
    ) {
      grid.setColumnVisible(target.fieldId, true);
      return;
    }
    located.current = target;
    grid.focusCell(row, Math.max(0, column));
  }, [props.locateTarget, grid]);
  useEffect(() => {
    if (!expanded) return;
    expansionTrigger.current?.focus({ preventScroll: true });
    function contain(event: FocusEvent) {
      const target = event.target;
      if (!(target instanceof Element) || region.current?.contains(target))
        return;
      const popup = target.closest('[role="dialog"],dialog');
      if (
        popup instanceof HTMLDialogElement &&
        popup.open &&
        region.current?.contains(popup)
      )
        return;
      if (
        popup?.id &&
        Array.from(
          region.current?.querySelectorAll("[aria-controls]") ?? [],
        ).some((node) => node.getAttribute("aria-controls") === popup.id)
      )
        return;
      expansionTrigger.current?.focus({ preventScroll: true });
    }
    document.addEventListener("focusin", contain);
    return () => {
      document.removeEventListener("focusin", contain);
      if (expansionTrigger.current?.isConnected)
        expansionTrigger.current.focus({ preventScroll: true });
    };
  }, [expanded]);
  const {
    buffer,
    saving,
    setSaving,
    setError,
    uncertain,
    remove,
    setRemove,
    busy,
    onRemove,
  } = grid;
  return (
    <section
      ref={region}
      className={`master-sheet${expanded ? " is-expanded" : ""} is-${grid.sheet.layout.density}`}
      aria-label="Hoja de datos"
      aria-busy={busy || saving || uncertain}
      onKeyDown={(event) => {
        if (
          !event.defaultPrevented &&
          (event.ctrlKey || event.metaKey) &&
          !(
            event.target instanceof Element &&
            event.target.closest("input,textarea,select,[contenteditable=true]")
          )
        ) {
          if (
            event.key.toLowerCase() === "z" ||
            event.key.toLowerCase() === "y"
          ) {
            event.preventDefault();
            if (event.key.toLowerCase() === "y" || event.shiftKey) grid.redo();
            else grid.undo();
            return;
          }
        }
        if (!expanded || event.defaultPrevented) return;
        if (
          event.key === "Escape" &&
          !grid.edit &&
          !(
            event.target instanceof Element &&
            event.target.closest('[role="dialog"], dialog')
          )
        ) {
          event.preventDefault();
          setExpanded(false);
        }
        if (event.key === "Tab") {
          const nodes = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>(
              'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex="0"]',
            ),
          ).filter(
            (node) =>
              !node.closest("[hidden], dialog:not([open])") &&
              (!node.closest("details:not([open])") ||
                node.tagName === "SUMMARY") &&
              getComputedStyle(node).display !== "none",
          );
          if (event.shiftKey && document.activeElement === nodes[0]) {
            event.preventDefault();
            nodes.at(-1)?.focus();
          } else if (
            !event.shiftKey &&
            document.activeElement === nodes.at(-1)
          ) {
            event.preventDefault();
            nodes[0]?.focus();
          }
        }
      }}
    >
      <header className="master-sheet-context">
        <h1>
          {grid.contextLabel ??
            (grid.readOnly ? "Consulta de datos" : "Edición de datos")}
        </h1>
      </header>
      <MasterGridControls
        options={
          <MasterSheetTools
            showExpand={false}
            grid={grid}
            expanded={expanded}
            onExpand={(event) => {
              expansionTrigger.current = event.currentTarget;
              setExpanded((value) => !value);
            }}
          />
        }
        expand={
          <button
            ref={expansionTrigger}
            type="button"
            className="secondary master-compact-action"
            aria-label={expanded ? "Salir de hoja ampliada" : "Ampliar hoja"}
            title={expanded ? "Salir de hoja ampliada" : "Ampliar hoja"}
            onClick={() => setExpanded((value) => !value)}
          >
            <UiIcon name={expanded ? "sidebarCollapse" : "sidebarExpand"} />
            <span className="master-action-label">
              {expanded ? "Salir de hoja ampliada" : "Ampliar hoja"}
            </span>
          </button>
        }
        inspector={
          <MasterCellInspector
            key={`${grid.focus.row}:${grid.focus.column}`}
            grid={grid}
          />
        }

        onDictionary={() => setDictionary({})}
        grid={grid}
        reviewId={reviewId}
        reviewOpen={reviewOpen}
        onReview={() => {
          setReviewOpen(true);
          window.setTimeout(() => {
            reviewRef.current?.scrollIntoView?.({ block: "nearest" });
            reviewRef.current
              ?.querySelector("summary")
              ?.focus({ preventScroll: true });
          }, 0);
        }}
      />
      <MasterQueryChips grid={grid} />
      {grid.conflict && props.masterId && props.conflictContext && (
        <MasterConflictComparison
          key={JSON.stringify(props.conflictContext)}
          grid={grid}
          masterId={props.masterId}
          context={props.conflictContext}
          onAccessLost={props.onAccessLost}
        />
      )}
      <MasterChangeReview
        grid={grid}
        open={reviewOpen}
        onOpenChange={setReviewOpen}
        reviewRef={reviewRef}
        id={reviewId}
      />
      <MasterGridDiagnostics grid={grid} />
      {!grid.displayRows.length && (
        <p className="master-empty-message">
          {Object.keys(grid.filters).length +
          Object.keys(grid.facets?.filters ?? {}).length
            ? "No hay filas con estos filtros."
            : grid.editable
              ? "El borrador no tiene filas. Usa Agregar fila para empezar o prepara una importación."
              : "No hay filas disponibles en este documento."}
          {Object.keys(grid.filters).length +
            Object.keys(grid.facets?.filters ?? {}).length >
            0 &&
            grid.onFilterChange && (
              <button
                className="secondary"
                disabled={grid.saving || grid.uncertain || grid.filtersDisabled}
                onClick={() =>
                  grid.facets
                    ? grid.facets.onClear()
                    : grid.onFilterChange?.({})
                }
              >
                Limpiar filtros de la hoja
              </button>
            )}
        </p>
      )}
      {remove && onRemove && (
        <MasterDialog
          title="Confirmar retirada de fila"
          onClose={() => {
            if (!saving) setRemove(undefined);
          }}
        >
          <p>
            Se retirará esta fila guardada. Las versiones publicadas y el
            original se conservan.
          </p>
          <div className="master-toolbar">
            <button
              disabled={busy || saving || buffer.dirty}
              onClick={async () => {
                setSaving(true);
                try {
                  await onRemove(remove);
                  setRemove(undefined);
                } catch (failure) {
                  setError(errorOf(failure));
                } finally {
                  setSaving(false);
                }
              }}
            >
              Confirmar retirada de fila
            </button>
            <button
              className="secondary"
              disabled={saving}
              onClick={() => setRemove(undefined)}
            >
              Cancelar retirada
            </button>
          </div>
        </MasterDialog>
      )}

      <MasterGridTable
        grid={grid}
        onDictionary={(field) => setDictionary({ field })}
      />
      <footer className="master-grid-status">
        <span>
          {grid.displayRows.length} filas visibles · {grid.columns.length}{" "}
          columnas · {buffer.cells} celdas pendientes
          {grid.selection?.kind === "row"
            ? ` · Fila ${grid.selection.row + 1} seleccionada`
            : grid.selection?.kind === "column"
              ? ` · Columna ${grid.columns[grid.selection.column]?.label ?? ""} seleccionada`
              : ""}
        </span>
        {grid.pagination}
      </footer>
      {grid.pendingDialog}
      {dictionary && (
        <MasterFieldDictionary
          fields={grid.fields}
          selectedId={dictionary.field}
          onClose={() => setDictionary(undefined)}
        />
      )}
    </section>
  );
}
