import { useCallback, useEffect, useRef, useState } from "react";
import type { components } from "../../contract";
import type { GridField } from "./gridTypes";
import type { ValueFilters, RowsSort } from "./queryLimits";
import { createPortal } from "react-dom";
import { useColumnPopover } from "./useColumnPopover";
import { revealFocusedControl } from "../../shared/ui/revealFocusedControl";
import { UiIcon } from "../../shared/ui/UiIcon";
import { errorOf } from "../../shared/api/accessClient";
export type ValueSelection =
  components["schemas"]["MasterColumnFilterSelection"];
type ValuesPage = components["schemas"]["MasterColumnValuesPage"];
type Value = ValuesPage["values"][number];
export type MasterFacetOptions = {
  contextKey: string;
  filters: ValueFilters;
  sort?: RowsSort;
  load: (
    field: string,
    search: string,
    cursor: string | undefined,
    signal: AbortSignal,
  ) => Promise<ValuesPage>;
  validate: (field: string, value: ValueSelection | undefined) => void;
  onApply: (field: string, value: ValueSelection | undefined) => void;
  onSort: (sort: RowsSort | undefined) => void;
  commit: (
    field: string,
    value: ValueSelection | undefined,
    sort: RowsSort | undefined,
  ) => void;
  validateCommit: (
    field: string,
    value: ValueSelection | undefined,
    sort: RowsSort | undefined,
  ) => void;
  onClear: () => void;
  onRefresh?: () => void;
  restore: (
    legacy: Record<string, string>,
    filters: ValueFilters,
    sort: RowsSort | undefined,
  ) => void;
};
export function valueSelectionSummary(selection: ValueSelection) {
  return selection.mode === "values"
    ? `${selection.keys.length} valores`
    : selection.mode === "all"
      ? `Todos salvo ${selection.exclude_keys.length}`
      : `Contiene «${selection.search}»${selection.include_keys.length ? ` + ${selection.include_keys.length} incluidos` : ""}${selection.exclude_keys.length ? ` − ${selection.exclude_keys.length} excluidos` : ""}`;
}
export function selectedValue(value: Value, selection: ValueSelection) {
  return selection.mode === "values"
    ? selection.keys.includes(value.key)
    : selection.mode === "all"
      ? !selection.exclude_keys.includes(value.key)
      : ((value.value !== null && value.value.includes(selection.search)) ||
          selection.include_keys.includes(value.key)) &&
        !selection.exclude_keys.includes(value.key);
}
export function toggleSelectedValue(
  value: Value,
  selection: ValueSelection,
  checked: boolean,
): ValueSelection {
  const without = (keys: string[]) => keys.filter((key) => key !== value.key);
  if (selection.mode === "values")
    return {
      mode: "values",
      keys: [...without(selection.keys), ...(checked ? [value.key] : [])],
    };
  if (selection.mode === "all")
    return {
      mode: "all",
      exclude_keys: [
        ...without(selection.exclude_keys),
        ...(!checked ? [value.key] : []),
      ],
    };
  const matches =
    value.value !== null && value.value.includes(selection.search);
  return {
    ...selection,
    include_keys: [
      ...without(selection.include_keys),
      ...(checked && !matches ? [value.key] : []),
    ],
    exclude_keys: [
      ...without(selection.exclude_keys),
      ...(!checked && matches ? [value.key] : []),
    ],
  };
}
export function MasterValueFilter(props: {
  field: GridField;
  facets: MasterFacetOptions;
  legacy?: string;
  disabled: boolean;
}) {
  return (
    <ValueFilterContext
      key={`${props.facets.contextKey}:${props.field.id}`}
      {...props}
    />
  );
}
function ValueFilterContext({
  field,
  facets,
  legacy,
  disabled,
}: Parameters<typeof MasterValueFilter>[0]) {
  const [open, setOpen] = useState(false);
  const { trigger, popup, id, close } = useColumnPopover(open, setOpen, 360);
  const [pendingSort, setPendingSort] = useState(facets.sort);
  const [selection, setSelection] = useState<ValueSelection>(
    facets.filters[field.id] ?? { mode: "all", exclude_keys: [] },
  );
  const [search, setSearch] = useState("");
  const [lookup, setLookup] = useState("");
  const [reload, setReload] = useState(0);
  const [values, setValues] = useState<Value[]>([]);
  const [page, setPage] = useState<ValuesPage>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | undefined>(undefined);
  const ticket = useRef(0);
  const searchPending = useRef(false);
  const loader = useRef(facets.load);
  loader.current = facets.load;
  const load = useCallback(
    async (cursor?: string) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      const serial = ++ticket.current;
      setBusy(true);
      setError("");
      if (!cursor) {
        setPage(undefined);
        setValues([]);
      }
      try {
        const result = await loader.current(
          field.id,
          lookup,
          cursor,
          controller.signal,
        );
        if (controller.signal.aborted || serial !== ticket.current) return;
        if (result.field_id !== field.id)
          throw new Error("La respuesta no corresponde a esta columna.");
        setPage(result);
        setValues((previous) =>
          cursor
            ? [
                ...previous,
                ...result.values.filter(
                  (value) => !previous.some((old) => old.key === value.key),
                ),
              ]
            : result.values,
        );
      } catch (reason) {
        if (!controller.signal.aborted && serial === ticket.current)
          setError(errorOf(reason));
      } finally {
        if (!controller.signal.aborted && serial === ticket.current)
          setBusy(false);
      }
    },
    [field.id, lookup],
  );
  useEffect(() => {
    if (open) {
      setValues([]);
      void load();
    }
    return () => request.current?.abort();
  }, [open, load, reload]);
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      if (!searchPending.current) return;
      searchPending.current = false;
      if (Array.from(search).length <= 150) {
        setLookup(search);
        setReload((value) => value + 1);
      } else {
        setError("La búsqueda admite hasta 150 caracteres.");
        setBusy(false);
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [open, search]);
  const update = (next: ValueSelection) => {
    try {
      facets.validateCommit(field.id, next, pendingSort);
      setSelection(next);
      setError("");
    } catch (reason) {
      setError(errorOf(reason));
    }
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="master-column-filter-trigger secondary"
        data-filter-active={!!(facets.filters[field.id] || legacy) || undefined}
        onFocus={(event) => revealFocusedControl(event.currentTarget)}
        aria-label={`Filtrar columna ${field.label}`}
        aria-controls={open ? id : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          setPendingSort(facets.sort);
          setSelection(
            facets.filters[field.id] ?? { mode: "all", exclude_keys: [] },
          );
          setOpen(true);
        }}
      >
        <UiIcon name="filter" />
        {facets.filters[field.id] || legacy ? (
          <span className="master-filter-dot" aria-label="Filtro aplicado" />
        ) : null}
      </button>
      {open &&
        trigger.current &&
        createPortal(
          <div
            ref={popup}
            id={id}
            role="dialog"
            aria-label={`Filtro de ${field.label}`}
            className="master-column-filter-popup master-value-filter-popup"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                close();
              }
            }}
          >
            <div className="master-column-filter-title">
              <strong>{field.label}</strong>
              <button
                type="button"
                className="secondary"
                aria-label={`Cerrar filtro de ${field.label}`}
                onClick={() => close()}
              >
                <UiIcon name="close" />
              </button>
            </div>
            <div className="master-value-filter">
              <div className="master-toolbar">
                <button
                  type="button"
                  className="secondary"
                  aria-pressed={
                    pendingSort?.field_id === field.id &&
                    pendingSort.direction === "asc"
                  }
                  onClick={() => {
                    setPendingSort({
                      field_id: field.id,
                      direction: "asc",
                      nulls: "first",
                    });
                  }}
                >
                  <UiIcon name="arrow" />
                  Ordenar A–Z
                </button>
                <button
                  type="button"
                  className="secondary"
                  aria-pressed={
                    pendingSort?.field_id === field.id &&
                    pendingSort.direction === "desc"
                  }
                  onClick={() => {
                    setPendingSort({
                      field_id: field.id,
                      direction: "desc",
                      nulls: "last",
                    });
                  }}
                >
                  <UiIcon name="arrow" />
                  Ordenar Z–A
                </button>
              </div>
              {legacy && (
                <p className="muted">
                  Hay un filtro de texto anterior. Aplicar esta selección lo
                  sustituirá.
                </p>
              )}
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (Array.from(search).length > 150) {
                    setError("La búsqueda admite hasta 150 caracteres.");
                    return;
                  }
                  setLookup(search);
                  searchPending.current = false;
                  setReload((value) => value + 1);
                }}
              >
                <label>
                  Buscar valores
                  <input
                    value={search}
                    onChange={(event) => {
                      request.current?.abort();
                      setPage(undefined);
                      setValues([]);
                      searchPending.current = true;
                      setBusy(true);
                      setSearch(event.target.value);
                    }}
                  />
                </label>
                <small>
                  Todo el documento · distingue mayúsculas y espacios.
                </small>
              </form>
              <div className="master-toolbar master-facet-selection-actions">
                <button
                  type="button"
                  className="secondary"
                  aria-label="Todos los valores"
                  title="Todos los valores"
                  onClick={() => update({ mode: "all", exclude_keys: [] })}
                >
                  Todos
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => update({ mode: "values", keys: [] })}
                >
                  Ninguno
                </button>
                <button
                  type="button"
                  className="secondary"
                  aria-label="Seleccionar búsqueda completa"
                  title="Seleccionar búsqueda completa"
                  onClick={() =>
                    update({
                      mode: "search",
                      search,
                      include_keys: [],
                      exclude_keys: [],
                    })
                  }
                >
                  Búsqueda
                </button>
              </div>
              <p role="status">
                {valueSelectionSummary(selection)}
                {page
                  ? ` · ${page.distinct_count} valores en esta búsqueda`
                  : ""}
              </p>
              {error && (
                <div role="alert">
                  <p>{error}</p>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setReload((value) => value + 1)}
                  >
                    Reiniciar consulta de valores
                  </button>
                  {facets.onRefresh && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        close();
                        facets.onRefresh?.();
                      }}
                    >
                      Actualizar lectura del documento
                    </button>
                  )}
                </div>
              )}
              {busy && <p role="status">Consultando valores…</p>}
              <ul className="master-facet-values">
                {values.map((value) => (
                  <li key={value.key}>
                    <label>
                      <input
                        type="checkbox"
                        checked={selectedValue(value, selection)}
                        onChange={(event) =>
                          update(
                            toggleSelectedValue(
                              value,
                              selection,
                              event.target.checked,
                            ),
                          )
                        }
                      />
                      <span className="master-facet-value">
                        {value.value === null
                          ? "Sin valor (nulo)"
                          : value.value === ""
                            ? "Cadena vacía"
                            : value.value.trim() === ""
                              ? `Solo espacios: ${value.value.replace(/ /g, "␠").replace(/\t/g, "⇥").replace(/\n/g, "↵")}`
                              : value.value}
                      </span>
                      <small>{value.count}</small>
                    </label>
                  </li>
                ))}
              </ul>
              {!busy && !error && page && !values.length && (
                <p>No hay valores con esta búsqueda.</p>
              )}
              {page?.next_cursor && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void load(page.next_cursor ?? undefined)}
                >
                  Cargar más valores
                </button>
              )}
              <div className="master-filter-actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    try {
                      const next =
                        selection.mode === "all" &&
                        !selection.exclude_keys.length
                          ? undefined
                          : selection;
                      facets.validateCommit(field.id, next, pendingSort);
                      facets.commit(field.id, next, pendingSort);
                      close();
                    } catch (reason) {
                      setError(errorOf(reason));
                    }
                  }}
                >
                  <UiIcon name="check" />
                  Aplicar
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => close()}
                >
                  <UiIcon name="close" />
                  Cancelar
                </button>
              </div>
            </div>
          </div>,
          trigger.current.closest("dialog") ?? document.body,
        )}
    </>
  );
}
