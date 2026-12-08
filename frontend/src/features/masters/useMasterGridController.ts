import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ClipboardEvent,
} from "react";
import { ApiError, errorOf } from "../../shared/api/accessClient";
import {
  type GridChanges,
  type GridField,
  type GridRow,
  protectedField,
} from "./gridTypes";
import { useMasterGridBuffer } from "./useMasterGridBuffer";
import type { ColumnFilters } from "./MasterColumnFilters";
import { useMasterSheetView } from "./useMasterSheetView";
import { effectivePins, type SheetIdentity } from "./sheetPreferences";
import {
  useMasterPendingTransition,
  type PendingMasterActions,
} from "./pendingMasterChanges";
import type { ReactNode } from "react";
import type { ValueSelection } from "./MasterValueFilter";
import type { RowsSort } from "./queryLimits";
type Cell = { row: number; column: number };
export function useMasterGridController({
  fields,
  rows,
  readOnly,
  busy = false,
  offset = 0,
  totalCount,
  period,
  onSaveChanges,
  onRemove,
  onDirtyChange,
  filters = {},
  filtersDisabled = false,
  onFilterChange,
  viewIdentity,
  diagnostics = [],
  onPendingActions,
  contextLabel,
  pagination,
  baselineKey,
  facets,
}: {
  fields: GridField[];
  rows: GridRow[];
  readOnly: boolean;
  busy?: boolean;
  offset?: number;
  totalCount?: number;
  period?: string;
  onSaveChanges?: (
    changes: GridChanges,
    onCommitted?: () => void,
  ) => Promise<void>;
  onRemove?: (id: string) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  filters?: ColumnFilters;
  filtersDisabled?: boolean;
  onFilterChange?: (filters: ColumnFilters) => void;
  viewIdentity?: SheetIdentity;
  diagnostics?: GridRow["diagnostics"];
  onPendingActions?: (actions: PendingMasterActions | undefined) => void;
  contextLabel?: ReactNode;
  pagination?: ReactNode;
  baselineKey?: string;
  facets?: import("./MasterValueFilter").MasterFacetOptions;
  conflictContext?: import("../../contract").components["schemas"]["MasterConflictContext"];
  masterId?: string;
  onAccessLost?: () => void;
  locateTarget?: {
    rowId: string;
    fieldId: string | null;
    revision: number;
    schemaId: string;
  };
}) {
  const buffer = useMasterGridBuffer(fields, rows, readOnly, baselineKey);
  const pendingActions = useRef<PendingMasterActions | undefined>(undefined);
  const pendingTransition = useMasterPendingTransition(
    buffer.dirty,
    pendingActions,
    viewIdentity?.context,
  );
  const sheet = useMasterSheetView(fields, viewIdentity);
  const hidden = sheet.layout.hidden;
  const setHidden = (value: string[]) => sheet.update({ hidden: value });
  const [focus, setFocus] = useState<Cell>({ row: 0, column: 0 });
  const [selection, setSelection] = useState<
    { kind: "row"; row: number } | { kind: "column"; column: number }
  >();
  const [edit, setEdit] = useState<{
    row: string;
    field: string;
    initial: string | null | undefined;
  }>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [remove, setRemove] = useState<string>();
  const table = useRef<HTMLTableElement>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  useLayoutEffect(() => {
    const node = table.current?.parentElement;
    if (!node) return;
    const measure = () => setViewportWidth(node.clientWidth);
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    observer?.observe(node);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  const lock = useRef(false);
  const active = fields.filter((field) => !field.retired);
  const first = active.find((field) => field.is_key) ?? active[0];
  const columns = sheet.layout.order
    .flatMap((id) => active.find((field) => field.id === id) ?? [])
    .filter(
      (field) =>
        field.id === first?.id ||
        !hidden.includes(field.id) ||
        !!filters[field.id] ||
        !!facets?.filters[field.id],
    );
  const editable = !readOnly && !!onSaveChanges;
  const pins = effectivePins(sheet.layout, columns, viewportWidth);
  const columnKey = JSON.stringify(columns.map((field) => field.id));
  const previousColumns = useRef(columnKey);
  useLayoutEffect(() => {
    const oldIds = JSON.parse(previousColumns.current) as string[];
    const nextIds = JSON.parse(columnKey) as string[];
    previousColumns.current = columnKey;
    setFocus((previous) => {
      const next = nextIds.indexOf(oldIds[previous.column]);
      const column =
        next >= 0
          ? next
          : Math.max(0, Math.min(previous.column, nextIds.length - 1));
      const row = Math.max(0, Math.min(previous.row, buffer.rows.length - 1));
      return column === previous.column && row === previous.row
        ? previous
        : { row, column };
    });
  }, [columnKey, buffer.rows.length]);
  function setColumnVisible(id: string, visible: boolean) {
    const nextHidden = visible
      ? hidden.filter((item) => item !== id)
      : [...hidden, id];
    setHidden(nextHidden);
  }
  const changes = buffer.snapshot();
  const changeSummary = {
    rows: changes.updates.length + changes.creates.length,
    columns: [
      ...new Set(
        [...changes.updates, ...changes.creates].flatMap((row) =>
          Object.keys(row.values),
        ),
      ),
    ],
  };
  const displayRows = buffer.rows
    .map((row) =>
      buffer.newIds.has(row.id) && period
        ? {
            ...row,
            values: {
              ...row.values,
              ...Object.fromEntries(
                fields
                  .filter((field) => protectedField(field) && !field.retired)
                  .map((field) => [field.id, period.replace(/-/g, "")]),
              ),
            },
          }
        : row,
    )
    .map((row) => ({
      ...row,
      diagnostics: [
        ...(row.diagnostics ?? []),
        ...diagnostics.filter((issue) => issue.row_ids.includes(row.id)),
      ],
    }));
  const rowNumber = (row: GridRow, index: number) =>
    buffer.newIds.has(row.id)
      ? (totalCount ?? offset + rows.length) +
        [...buffer.newIds].indexOf(row.id) +
        1
      : offset + index + 1;
  useEffect(() => {
    onDirtyChange?.(buffer.dirty);
    return () => onDirtyChange?.(false);
  }, [buffer.dirty, onDirtyChange]);
  useEffect(() => {
    if (readOnly) {
      setEdit(undefined);
      setConflict(false);
      setUncertain(false);
      setError("");
    }
  }, [readOnly]);
  function focusCell(row: number, column: number) {
    buffer.endEdit();
    setSelection(undefined);
    setFocus({ row, column });
    window.setTimeout(
      () =>
        table.current
          ?.querySelector<HTMLButtonElement>(
            `[data-grid-row="${row}"][data-grid-column="${column}"]`,
          )
          ?.focus(),
      0,
    );
  }
  function begin(row: number, column: number, replacement?: string) {
    const target = buffer.rows[row];
    const field = columns[column];
    if (
      busy ||
      saving ||
      uncertain ||
      !editable ||
      !target ||
      !field ||
      protectedField(field)
    )
      return;
    setSelection(undefined);
    setEdit({
      row: target.id,
      field: field.id,
      initial: target.values[field.id],
    });
    buffer.endEdit();
    buffer.beginEdit();
    setFocus({ row, column });
    if (
      replacement !== undefined &&
      !buffer.setValue(target.id, field.id, replacement)
    ) {
      setError(
        "El bloque admite hasta 500 filas modificadas o nuevas. Guarda antes de continuar.",
      );
      setEdit(undefined);
    }
    if (!conflict) setError("");
  }
  function finish(
    row: number,
    column: number,
    key: "Enter" | "Tab" | "blur",
    reverse = false,
  ) {
    buffer.endEdit();
    setEdit(undefined);
    if (key === "blur") return;
    const direction = reverse ? -1 : 1;
    let nextRow = row;
    let nextColumn = column;
    for (
      let attempt = 0;
      attempt < buffer.rows.length * columns.length;
      attempt++
    ) {
      if (key === "Enter") nextRow += direction;
      else {
        nextColumn += direction;
        if (nextColumn >= columns.length) {
          nextColumn = 0;
          nextRow++;
        }
        if (nextColumn < 0) {
          nextColumn = columns.length - 1;
          nextRow--;
        }
      }
      if (nextRow < 0 || nextRow >= buffer.rows.length) break;
      if (!protectedField(columns[nextColumn])) {
        begin(nextRow, nextColumn);
        return;
      }
    }
    focusCell(row, column);
  }
  function move(
    event: KeyboardEvent<HTMLButtonElement>,
    row: number,
    column: number,
  ) {
    const directions: Record<string, Cell> = {
      ArrowRight: { row, column: column + 1 },
      ArrowLeft: { row, column: column - 1 },
      ArrowDown: { row: row + 1, column },
      ArrowUp: { row: row - 1, column },
      Home: { row, column: 0 },
      End: { row, column: columns.length - 1 },
    };
    const next = directions[event.key];
    if (!next) return;
    event.preventDefault();
    focusCell(
      Math.max(0, Math.min(buffer.rows.length - 1, next.row)),
      Math.max(0, Math.min(columns.length - 1, next.column)),
    );
  }
  function paste(event: ClipboardEvent, row: number, column: number) {
    const text = event.clipboardData.getData("text/plain");
    if (busy || saving || uncertain || !editable || !/[\t\r\n]/.test(text))
      return;
    event.preventDefault();
    buffer.endEdit();
    const matrix = text
      .replace(/\r\n?/g, "\n")
      .replace(/\n$/, "")
      .split("\n")
      .map((line) => line.split("\t"));
    const targets: { id: string; field: string; value: string }[] = [];
    for (let r = 0; r < matrix.length; r++)
      for (let c = 0; c < matrix[r].length; c++) {
        const target = buffer.rows[row + r];
        const field = columns[column + c];
        if (!target || !field || protectedField(field)) {
          setError(
            "El bloque incluye celdas protegidas o queda fuera de las filas visibles. Agrega las filas necesarias y revisa las columnas antes de pegar.",
          );
          return;
        }
        targets.push({ id: target.id, field: field.id, value: matrix[r][c] });
      }
    if (
      !buffer.setValues(
        targets.map((target) => ({
          id: target.id,
          fieldId: target.field,
          value: target.value,
        })),
      )
    )
      setError(
        "Puedes guardar hasta 500 filas modificadas o nuevas a la vez. Guarda este bloque antes de continuar.",
      );
    setEdit(undefined);
  }
  async function save() {
    if (!onSaveChanges || !buffer.dirty || lock.current || conflict || busy)
      return false;
    lock.current = true;
    buffer.endEdit();
    setSaving(true);
    setEdit(undefined);
    setError("");
    try {
      await onSaveChanges(buffer.snapshot(), () => buffer.reset());
      buffer.reset();
      setUncertain(false);
      return true;
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.serverMessage
          ? failure.serverMessage
          : errorOf(failure),
      );
      if (failure instanceof ApiError && failure.status === 409) {
        setConflict(true);
        setUncertain(false);
      } else
        setUncertain(!(failure instanceof ApiError) || failure.status >= 500);
      return false;
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }
  useEffect(() => {
    pendingActions.current = {
      save,
      discard: () => {
        buffer.reset();
        setEdit(undefined);
        setError("");
        setConflict(false);
      },
      canSave: buffer.dirty && !saving && !busy && !conflict && !uncertain,
      canDiscard: !saving && !uncertain,
    };
    onPendingActions?.(pendingActions.current);
    return () => onPendingActions?.(undefined);
  });
  function addRow() {
    const row = buffer.add();
    const column = columns.findIndex((field) => !protectedField(field));
    if (!row)
      setError(
        "Puedes guardar hasta 500 filas modificadas o nuevas a la vez. Guarda este bloque antes de agregar otra fila.",
      );
    if (row && column >= 0) {
      setFocus({ row: buffer.rows.length, column });
      setEdit({ row: row.id, field: columns[column].id, initial: "" });
    }
  }
  const copyText = [
    ["Acción", "Fila", ...columns.map((field) => field.label)].join("\t"),
    ...displayRows.flatMap((row, index) => {
      const action = buffer.newIds.has(row.id)
        ? "Nueva"
        : changes.updates.some((change) => change.id === row.id)
          ? "Editar"
          : "";
      return action
        ? [
            [
              action,
              String(rowNumber(row, index)),
              ...columns.map((field) =>
                (row.values[field.id] ?? "").replace(/[\t\r\n]/g, " "),
              ),
            ].join("\t"),
          ]
        : [];
    }),
  ].join("\n");
  return {
    changeSummary,
    buffer,
    contextLabel,
    pagination,
    facets: facets
      ? {
          ...facets,
          commit: (
            field: string,
            value: ValueSelection | undefined,
            sort: RowsSort | undefined,
          ) => {
            facets.validateCommit(field, value, sort);
            pendingTransition.request(() => facets.commit(field, value, sort));
          },
          onClear: () => pendingTransition.request(() => facets.onClear()),
          onApply: (
            field: string,
            value: import("./MasterValueFilter").ValueSelection | undefined,
          ) => pendingTransition.request(() => facets.onApply(field, value)),
          onSort: (sort: import("./queryLimits").RowsSort | undefined) =>
            pendingTransition.request(() => facets.onSort(sort)),
        }
      : undefined,
    sheet,
    pins,
    fields,
    baselineRows: rows,
    hidden,
    setHidden,
    setColumnVisible,
    focus,
    selection,
    setSelection,
    selectRow: (row: number) => {
      buffer.endEdit();
      setFocus({ row, column: focus.column });
      setSelection({ kind: "row", row });
    },
    selectColumn: (column: number) => {
      buffer.endEdit();
      setFocus({ row: focus.row, column });
      setSelection({ kind: "column", column });
    },
    setFocus,
    edit,
    setEdit,
    saving,
    setSaving,
    error,
    setError,
    conflict,
    setConflict,
    uncertain,
    remove,
    setRemove,
    table,
    active,
    first,
    columns,
    editable,
    changes,
    copyText,
    begin,
    finish,
    move,
    paste,
    save,
    undo: () => {
      if (busy || saving || uncertain || conflict) return;
      buffer.undo();
      setEdit(undefined);
    },
    redo: () => {
      if (busy || saving || uncertain || conflict) return;
      buffer.redo();
      setEdit(undefined);
    },
    addRow,
    focusCell,
    readOnly,
    busy,
    offset,
    onRemove,
    rowNumber,
    displayRows,
    filters,
    filtersDisabled,
    onFilterChange: onFilterChange
      ? (next: ColumnFilters) =>
          pendingTransition.request(() => onFilterChange(next))
      : undefined,
    applyFilters: onFilterChange,
    requestTransition: pendingTransition.request,
    pendingDialog: pendingTransition.dialog,
  };
}
export type MasterGridController = ReturnType<typeof useMasterGridController>;
export type MasterGridOptions = Parameters<typeof useMasterGridController>[0];
