import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { UiIcon } from "./UiIcon";
import "./TablePresentation.css";
export type TableColumn = {
  id: string;
  label: string;
  width: number;
  essential?: boolean;
  minWidth?: number;
};
export type TableIdentity = {
  userId: string;
  tableId: string;
  authorization: string;
};
type Layout = { widths: Record<string, number>; hidden: string[] };
const bounded = (value: number, min = 140) =>
  Math.max(Math.max(140, Math.min(640, min)), Math.min(640, Math.round(value)));
const fingerprint = (text: string) => {
  let value = 2166136261;
  for (const char of text)
    value = Math.imul(value ^ char.charCodeAt(0), 16777619);
  return (value >>> 0).toString(16);
};
const storageKey = (identity: TableIdentity) =>
  `bigic.table.v1:${encodeURIComponent(identity.userId)}:${encodeURIComponent(identity.tableId)}`;
function readLayout(
  definitions: TableColumn[],
  identity?: TableIdentity,
): { layout: Layout; message: string } {
  const empty = { layout: { widths: {}, hidden: [] } as Layout, message: "" };
  if (!identity) return empty;
  try {
    const text = localStorage.getItem(storageKey(identity));
    if (!text) return empty;
    if (text.length > 8192) throw new Error("size");
    const raw = JSON.parse(text) as {
      signature?: unknown;
      widths?: unknown;
      hidden?: unknown;
    };
    if (raw.signature !== fingerprint(identity.authorization))
      throw new Error("access");
    const widths: Record<string, number> = {};
    if (raw.widths && typeof raw.widths === "object")
      for (const field of definitions) {
        const width = (raw.widths as Record<string, unknown>)[field.id];
        if (typeof width === "number" && Number.isFinite(width))
          widths[field.id] = bounded(width, field.minWidth);
      }
    const hidden = Array.isArray(raw.hidden)
      ? definitions
          .filter(
            (field) =>
              !field.essential &&
              raw.hidden instanceof Array &&
              raw.hidden.includes(field.id),
          )
          .map((field) => field.id)
      : [];
    return { layout: { widths, hidden }, message: "" };
  } catch {
    try {
      localStorage.removeItem(storageKey(identity));
    } catch {
      /* Storage may be disabled. */
    }
    return {
      ...empty,
      message:
        "Se descartaron preferencias de tabla inválidas o incompatibles con tu acceso.",
    };
  }
}
export function useTableColumns(
  definitions: TableColumn[],
  identity?: TableIdentity,
) {
  const boundary = JSON.stringify([
    identity?.userId,
    identity?.tableId,
    identity?.authorization,
    definitions.map((field) => field.id),
  ]);
  const [saved, setSaved] = useState(() => readLayout(definitions, identity));
  const [notice, setNotice] = useState("");
  const current = useRef(boundary);
  const draft = useRef(saved.layout);
  const layout =
    current.current === boundary
      ? saved.layout
      : readLayout(definitions, identity).layout;
  useLayoutEffect(() => {
    if (current.current !== boundary) {
      const next = readLayout(definitions, identity);
      current.current = boundary;
      draft.current = next.layout;
      setSaved(next);
      setNotice("");
    }
  }, [boundary, definitions, identity]);
  function update(next: Layout) {
    draft.current = next;
    setSaved((previous) => ({ ...previous, layout: next }));
  }
  function commit() {
    if (!identity) return;
    try {
      localStorage.setItem(
        storageKey(identity),
        JSON.stringify({
          signature: fingerprint(identity.authorization),
          ...draft.current,
        }),
      );
      setNotice("");
    } catch {
      setNotice(
        "La tabla mantiene el ajuste en esta sesión; no se pudo guardar en este navegador.",
      );
    }
  }
  const visible = (id: string) =>
    !layout.hidden.includes(id) ||
    definitions.some((column) => column.id === id && column.essential);
  const width = (id: string) => {
    const column = definitions.find((field) => field.id === id);
    return bounded(layout.widths[id] ?? column?.width ?? 200, column?.minWidth);
  };
  return {
    definitions,
    visible,
    width,
    message: notice || saved.message,
    total: definitions
      .filter((column) => visible(column.id))
      .reduce((sum, column) => sum + width(column.id), 0),
    resize: (id: string, value: number) => {
      if (
        Number.isFinite(value) &&
        definitions.some((field) => field.id === id)
      )
        update({
          ...draft.current,
          widths: {
            ...draft.current.widths,
            [id]: bounded(
              value,
              definitions.find((field) => field.id === id)?.minWidth,
            ),
          },
        });
    },
    commit,
    toggle: (id: string, show: boolean) => {
      if (!definitions.find((column) => column.id === id)?.essential) {
        update({
          ...draft.current,
          hidden: show
            ? draft.current.hidden.filter((item) => item !== id)
            : [...new Set([...draft.current.hidden, id])],
        });
        commit();
      }
    },
    reset: () => {
      update({ widths: {}, hidden: [] });
      commit();
    },
  };
}
type Columns = ReturnType<typeof useTableColumns>;
export function TableColumnHeader({
  column,
  layout,
  resize = true,
  children,
}: {
  column: TableColumn;
  layout: Columns;
  resize?: boolean;
  children?: ReactNode;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const width = layout.width(column.id);
  const minimum = bounded(column.minWidth ?? 140);
  if (!layout.visible(column.id)) return null;
  return (
    <th
      scope="col"
      role="columnheader"
      aria-label={column.label}
      className={resize ? "presentation-column-header" : undefined}
      style={{ width, minWidth: width, maxWidth: width }}
    >
      {children ?? column.label}
      {resize && (
        <span
          className="presentation-column-resize"
          role="separator"
          aria-label={`Ancho de ${column.label}`}
          aria-orientation="vertical"
          aria-valuemin={minimum}
          aria-valuemax={640}
          aria-valuenow={width}
          tabIndex={0}
          onPointerDown={(event) => {
            event.preventDefault();
            drag.current = { x: event.clientX, width };
            event.currentTarget.setPointerCapture?.(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (drag.current)
              layout.resize(
                column.id,
                drag.current.width + event.clientX - drag.current.x,
              );
          }}
          onPointerUp={(event) => {
            drag.current = null;
            layout.commit();
            if (event.currentTarget.hasPointerCapture?.(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onPointerCancel={() => {
            drag.current = null;
            layout.commit();
          }}
          onKeyDown={(event) => {
            const next =
              event.key === "ArrowLeft"
                ? width - 16
                : event.key === "ArrowRight"
                  ? width + 16
                  : event.key === "Home"
                    ? minimum
                    : event.key === "End"
                      ? 640
                      : undefined;
            if (next !== undefined) {
              event.preventDefault();
              layout.resize(column.id, next);
              layout.commit();
            }
          }}
        />
      )}
    </th>
  );
}
export function ColumnVisibility({
  layout,
  label,
}: {
  layout: Columns;
  label: string;
}) {
  return (
    <details className="presentation-column-picker">
      <summary>
        <UiIcon name="settings" />
        {label}
      </summary>
      <p>
        Solo cambia las columnas visibles. La identidad y las acciones
        esenciales permanecen disponibles.
      </p>
      {layout.definitions.map((column) => (
        <label key={column.id}>
          <input
            type="checkbox"
            checked={layout.visible(column.id)}
            disabled={column.essential}
            onChange={(event) => layout.toggle(column.id, event.target.checked)}
          />
          {column.label}
          {column.essential ? " · Esencial" : ""}
        </label>
      ))}
      <button className="secondary" onClick={layout.reset}>
        Restablecer columnas y anchos
      </button>
      <p role="status">{layout.message}</p>
    </details>
  );
}
export function TableSkeleton({
  labels,
  rows = 5,
  controls = false,
}: {
  labels: string[];
  rows?: number;
  controls?: boolean;
}) {
  return (
    <div className="presentation-skeleton-layout" aria-hidden="true">
      {controls && (
        <div className="presentation-skeleton-controls">
          <span />
          <span />
        </div>
      )}
      <div className="presentation-skeleton" aria-hidden="true">
        <table className="presentation-table">
          <thead>
            <tr>
              {labels.map((label) => (
                <th key={label}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rows }, (_, row) => (
              <tr key={row}>
                {labels.map((label) => (
                  <td key={label}>
                    <span />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
