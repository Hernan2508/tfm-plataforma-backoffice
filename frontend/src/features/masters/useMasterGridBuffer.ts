import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  protectedField,
  type GridChanges,
  type GridField,
  type GridRow,
} from "./gridTypes";
type Buffer = {
  edits: Record<string, Record<string, string | null>>;
  added: GridRow[];
};
const empty = (): Buffer => ({ edits: {}, added: [] });
export function useMasterGridBuffer(
  fields: GridField[],
  rows: GridRow[],
  readOnly: boolean,
  baselineKey?: string,
) {
  const [buffer, setBuffer] = useState<Buffer>(empty);
  const current = useRef(buffer);
  const past = useRef<Buffer[]>([]);
  const future = useRef<Buffer[]>([]);
  const rowsKey = useMemo(() => JSON.stringify(rows), [rows]);
  const baseline = baselineKey ?? rowsKey;
  const previousBaseline = useRef(baseline);
  const hasPending = !!(
    Object.keys(buffer.edits).length || buffer.added.length
  );
  const editing = useRef<
    | { before: Buffer; past: Buffer[]; future: Buffer[]; changed: boolean }
    | undefined
  >(undefined);
  function change(next: Buffer) {
    if (JSON.stringify(next) === JSON.stringify(current.current)) return;
    if (!editing.current?.changed) {
      past.current = [...past.current.slice(-99), current.current];
      if (editing.current) editing.current.changed = true;
    }
    future.current = [];
    current.current = next;
    setBuffer(next);
  }
  function reset() {
    past.current = [];
    future.current = [];
    editing.current = undefined;
    current.current = empty();
    setBuffer(current.current);
  }
  function beginEdit() {
    editing.current = {
      before: current.current,
      past: past.current,
      future: future.current,
      changed: false,
    };
  }
  function endEdit(cancel = false) {
    if (cancel && editing.current?.changed) {
      current.current = editing.current.before;
      past.current = editing.current.past;
      future.current = editing.current.future;
      setBuffer(current.current);
    }
    editing.current = undefined;
  }
  function undo() {
    if (readOnly) return;
    endEdit();
    const previous = past.current.pop();
    if (!previous) return;
    future.current = [current.current, ...future.current];
    current.current = previous;
    setBuffer(previous);
  }
  function redo() {
    if (readOnly) return;
    endEdit();
    const next = future.current.shift();
    if (!next) return;
    past.current = [...past.current.slice(-99), current.current];
    current.current = next;
    setBuffer(next);
  }
  useLayoutEffect(() => {
    if (readOnly) {
      past.current = [];
      future.current = [];
      editing.current = undefined;
      current.current = empty();
      setBuffer(current.current);
    }
  }, [readOnly]);
  useLayoutEffect(() => {
    if (previousBaseline.current === baseline || hasPending) return;
    previousBaseline.current = baseline;
    past.current = [];
    future.current = [];
    editing.current = undefined;
    current.current = empty();
    setBuffer(current.current);
  }, [baseline, hasPending]);
  function setValues(
    updates: {
      id: string;
      fieldId: string;
      value: string | null | undefined;
    }[],
  ) {
    if (readOnly) return false;
    const next: Buffer = {
      edits: { ...current.current.edits },
      added: [...current.current.added],
    };
    for (const { id, fieldId, value } of updates) {
      if (
        !fields.some(
          (field) =>
            field.id === fieldId && !field.retired && !protectedField(field),
        )
      )
        return false;
      const added = next.added.findIndex((row) => row.id === id);
      if (added >= 0) {
        if (value === undefined) return false;
        next.added[added] = {
          ...next.added[added],
          values: { ...next.added[added].values, [fieldId]: value },
        };
        continue;
      }
      const baseline = rows.find((row) => row.id === id);
      if (!baseline) return false;
      const values = { ...next.edits[id] };
      if (value === undefined || value === baseline.values[fieldId])
        delete values[fieldId];
      else values[fieldId] = value;
      if (Object.keys(values).length) next.edits[id] = values;
      else delete next.edits[id];
    }
    if (Object.keys(next.edits).length + next.added.length > 500) return false;
    change(next);
    return true;
  }
  function setValue(
    id: string,
    fieldId: string,
    value: string | null | undefined,
  ) {
    return setValues([{ id, fieldId, value }]);
  }
  function add() {
    endEdit();
    if (
      readOnly ||
      Object.keys(current.current.edits).length +
        current.current.added.length >=
        500
    )
      return undefined;
    const row = {
      id: crypto.randomUUID(),
      values: Object.fromEntries(
        fields
          .filter((field) => !field.retired && !protectedField(field))
          .map((field) => [field.id, ""]),
      ),
    };
    change({ ...current.current, added: [...current.current.added, row] });
    return row;
  }
  function removeLocal(id: string) {
    endEdit();
    if (!readOnly)
      change({
        ...current.current,
        added: current.current.added.filter((row) => row.id !== id),
      });
  }
  function snapshot(): GridChanges {
    return {
      updates: Object.entries(current.current.edits).map(([id, values]) => ({
        id,
        values: { ...values },
      })),
      creates: current.current.added.map((row) => ({
        id: row.id,
        values: { ...row.values },
      })),
    };
  }
  const visible = readOnly
    ? rows
    : [
        ...rows.map((row) => ({
          ...row,
          values: { ...row.values, ...buffer.edits[row.id] },
        })),
        ...buffer.added,
      ];
  const cells = Object.values(buffer.edits).reduce(
    (sum, values) => sum + Object.keys(values).length,
    0,
  );
  return {
    rows: visible,
    newIds: new Set(buffer.added.map((row) => row.id)),
    cells,
    added: buffer.added.length,
    dirty: !readOnly && !!(cells || buffer.added.length),
    setValue,
    setValues,
    add,
    removeLocal,
    reset,
    snapshot,
    beginEdit,
    endEdit,
    undo,
    redo,
    canUndo: !readOnly && past.current.length > 0,
    canRedo: !readOnly && future.current.length > 0,
  };
}
