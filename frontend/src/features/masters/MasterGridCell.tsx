import {
  useEffect,
  useRef,
  useId,
  type KeyboardEvent,
  type ClipboardEvent,
  type CSSProperties,
} from "react";
import { protectedField, type GridField, type GridRow } from "./gridTypes";
import { UiIcon } from "../../shared/ui/UiIcon";
import { diagnosticText } from "./diagnosticText";
export function MasterGridCell({
  row,
  field,
  rowIndex,
  columnIndex,
  number,
  editable,
  editing,
  selected,
  focused,
  busy,
  changed,
  onBegin,
  onChange,
  onFinish,
  onCancel,
  onMove,
  onFocus,
  onPaste,
  style,
  pinned,
}: {
  row: GridRow;
  field: GridField;
  rowIndex: number;
  columnIndex: number;
  number: number;
  editable: boolean;
  editing: boolean;
  selected: boolean;
  focused?: boolean;
  busy: boolean;
  changed: boolean;
  onBegin: (replacement?: string) => void;
  onChange: (value: string) => void;
  onFinish: (key: "Enter" | "Tab" | "blur", reverse?: boolean) => void;
  onCancel: () => void;
  onMove: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onFocus: () => void;
  onPaste: (event: ClipboardEvent) => void;
  style?: CSSProperties;
  pinned?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const issueId = useId();
  const replacing = useRef(false);
  useEffect(() => {
    if (editing) {
      input.current?.focus();
      if (replacing.current) {
        const length = input.current?.value.length ?? 0;
        input.current?.setSelectionRange(length, length);
      } else input.current?.select();
      replacing.current = false;
    }
  }, [editing]);
  const issues =
    row.diagnostics?.filter(
      (issue) => !issue.field_ids.length || issue.field_ids.includes(field.id),
    ) ?? [];
  const value = row.values[field.id];
  return (
    <td
      role="gridcell"
      aria-readonly={!editable}
      aria-selected={selected}
      style={style}
      data-pinned={pinned || undefined}
      data-pending={changed || undefined}
      data-row-id={row.id}
      data-field-id={field.id}
      data-cell-mode={
        editable ? "editable" : protectedField(field) ? "protected" : "readonly"
      }
      data-issue={
        issues.some((issue) => issue.severity === "error")
          ? "error"
          : issues.length
            ? "warning"
            : undefined
      }
    >
      {editing && editable ? (
        <input
          ref={input}
          className="master-cell-input"
          aria-label={`Valor de ${field.label}`}
          title={`Fila ${number}`}
          aria-describedby={issues.length ? issueId : undefined}
          aria-invalid={
            issues.some((issue) => issue.severity === "error") || undefined
          }
          value={value ?? ""}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          disabled={busy}
          onChange={(event) => onChange(event.target.value)}
          onBlur={() => onFinish("blur")}
          onPaste={onPaste}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter" || event.key === "Tab") {
              event.preventDefault();
              onFinish(event.key, event.shiftKey);
            }
            if (event.key === "Escape") {
              event.preventDefault();
              onCancel();
            }
          }}
        />
      ) : (
        <button
          type="button"
          className="master-cell"
          data-grid-row={rowIndex}
          data-grid-column={columnIndex}
          tabIndex={(focused ?? selected) ? 0 : -1}
          disabled={busy}
          aria-label={`${field.label}, fila ${number}: ${value === null ? "nulo" : value === undefined ? "sin valor" : value === "" ? "cadena vacía" : value}`}
          aria-describedby={issues.length ? issueId : undefined}
          title={
            issues.length
              ? issues.map((issue) => issue.code).join(", ")
              : (value ?? "Vacío")
          }
          onFocus={onFocus}
          onClick={(event) => {
            onFocus();
            event.currentTarget.focus({ preventScroll: true });
          }}
          onPaste={onPaste}
          onKeyDown={(event) => {
            if ((event.key === "Enter" || event.key === "F2") && editable) {
              event.preventDefault();
              onBegin();
            } else if (
              editable &&
              event.key.length === 1 &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              replacing.current = true;
              onBegin(event.key);
            } else onMove(event);
          }}
          onDoubleClick={() => {
            if (editable) onBegin();
          }}
        >
          {protectedField(field) && (
            <span className="master-protected-icon" title="Campo protegido">
              <UiIcon name="lock" />
            </span>
          )}
          {value ?? <span className="muted">—</span>}
          {issues.length > 0 && (
            <span
              className="master-cell-issue"
              aria-label={
                issues.some((issue) => issue.severity === "error")
                  ? "Error"
                  : "Aviso"
              }
            >
              !
            </span>
          )}
        </button>
      )}
      {issues.length > 0 && (
        <span id={issueId} className="master-cell-message">
          {issues
            .map(
              (issue) =>
                `${issue.severity === "error" ? "Error" : "Aviso"}: ${diagnosticText(issue.code)}`,
            )
            .join(" · ")}
        </span>
      )}
    </td>
  );
}
