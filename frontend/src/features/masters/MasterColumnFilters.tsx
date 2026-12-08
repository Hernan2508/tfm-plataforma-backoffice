import { useColumnPopover } from "./useColumnPopover";
import { useState } from "react";
import { createPortal } from "react-dom";
import { Form, Field } from "../../shared/ui/forms";
import { UiIcon } from "../../shared/ui/UiIcon";
import { revealFocusedControl } from "../../shared/ui/revealFocusedControl";
import type { GridField } from "./gridTypes";
export type ColumnFilters = Record<string, string>;
export function MasterColumnFilter({
  field,
  filters,
  disabled,
  onChange,
}: {
  field: GridField;
  filters: ColumnFilters;
  disabled: boolean;
  onChange: (filters: ColumnFilters) => void;
}) {
  const [open, setOpen] = useState(false);
  const { trigger, popup, id, close } = useColumnPopover(open, setOpen);
  const active = !!filters[field.id];
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="master-column-filter-trigger"
        data-filter-active={active || undefined}
        aria-label={`Filtrar columna ${field.label}${active ? `; contiene ${filters[field.id]}` : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-disabled={disabled}
        title={
          active ? `Contiene: ${filters[field.id]}` : `Filtrar ${field.label}`
        }
        onFocus={(event) => revealFocusedControl(event.currentTarget)}
        onClick={() => {
          if (!disabled) setOpen((value) => !value);
        }}
      >
        <UiIcon name={active ? "filter" : "chevron"} />
      </button>
      {open &&
        trigger.current &&
        createPortal(
          <div
            ref={popup}
            id={id}
            role="dialog"
            aria-label={`Filtro de ${field.label}`}
            className="master-column-filter-popup"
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
            <p>
              Contiene el texto en todas las filas. Se combina con los otros
              filtros.
            </p>
            <Form
              text="Aplicar filtro"
              disabled={disabled}
              success={false}
              reset={false}
              submit={async (values) => {
                const next = { ...filters };
                const value = values.contains.trim();
                if (value) next[field.id] = value;
                else delete next[field.id];
                if (Object.keys(next).length > 20)
                  throw new Error("Puedes combinar hasta 20 columnas.");
                if (
                  new TextEncoder().encode(JSON.stringify(next)).byteLength >
                  8192
                )
                  throw new Error(
                    "Los filtros superan 8 KiB. Reduce su contenido.",
                  );
                close();
                onChange(next);
              }}
            >
              <Field
                name="contains"
                label="Contiene"
                defaultValue={filters[field.id] ?? ""}
                maxLength={150}
                required={false}
              />
              <button
                type="button"
                className="secondary"
                disabled={disabled || !active}
                onClick={() => {
                  const next = { ...filters };
                  delete next[field.id];
                  close();
                  onChange(next);
                }}
              >
                Limpiar filtro
              </button>
            </Form>
          </div>,
          trigger.current.closest("dialog") ?? document.body,
        )}
    </>
  );
}
