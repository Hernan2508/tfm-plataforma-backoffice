import { UiIcon } from "../../shared/ui/UiIcon";
import { protectedField } from "./gridTypes";
import { MasterGridCell } from "./MasterGridCell";
import type { MasterGridController } from "./useMasterGridController";
import { MasterColumnFilter } from "./MasterColumnFilters";
import { MasterColumnResize } from "./MasterColumnResize";
import { MasterValueFilter } from "./MasterValueFilter";
export function MasterGridTable({
  grid,
  onDictionary,
}: {
  grid: MasterGridController;
  onDictionary?: (id: string) => void;
}) {
  const {
    buffer,
    focus,
    setFocus,
    edit,
    setEdit,
    saving,
    setError,
    uncertain,
    table,
    columns,
    editable,
    changes,
    begin,
    finish,
    move,
    paste,
    addRow,
    focusCell,
    readOnly,
    busy,
    onRemove,
    setRemove,
    rowNumber,
    displayRows,
    filters,
    filtersDisabled,
    onFilterChange,
    sheet,
    pins,
  } = grid;
  return (
    <div
      className="master-grid-scroll"
      tabIndex={0}
      role="region"
      aria-label="Datos de la maestra, desplazamiento horizontal y vertical"
    >
      <table
        ref={table}
        className="master-grid"
        style={{
          width:
            58 +
            columns.reduce((sum, field) => sum + sheet.width(field.id), 0) +
            (editable ? 180 : 0),
          minWidth: 0,
        }}
        role="grid"
        aria-readonly={readOnly}
        aria-colcount={columns.length + 1 + (editable ? 1 : 0)}
        aria-rowcount={buffer.rows.length + 1}
      >
        <caption className="master-sr-only">Datos de la maestra</caption>
        <thead>
          <tr role="row">
            <th className="master-row-number" role="columnheader">
              Fila
            </th>
            {columns.map((field, columnIndex) => (
              <th
                role="columnheader"
                aria-label={field.label}
                key={field.id}
                className="master-resizable-header"
                style={sheet.style(field.id, columns, true, pins)}
                data-pinned={pins.includes(field.id) || undefined}
                title={field.source_name}
              >
                <div className="master-column-heading">
                  <span>
                    <button
                      type="button"
                      className="master-select-column"
                      aria-label={`Seleccionar columna ${field.label}`}
                      aria-pressed={
                        grid.selection?.kind === "column" &&
                        grid.selection.column === columnIndex
                      }
                      onClick={() => grid.selectColumn(columnIndex)}
                    >
                      {field.label}
                    </button>
                    {field.is_key && <span title="Campo clave"> · Clave</span>}
                    {protectedField(field) && (
                      <span
                        title={
                          field.source_name === "Fecha"
                            ? "Fecha derivada, no editable"
                            : "Periodo derivado, no editable"
                        }
                      >
                        {" "}
                        · Protegido
                      </span>
                    )}
                  </span>
                  {onDictionary && (
                    <button
                      type="button"
                      className="secondary master-field-help"
                      aria-label={`Definición de ${field.label}`}
                      aria-haspopup="dialog"
                      onClick={() => onDictionary(field.id)}
                    >
                      <UiIcon name="help" />
                    </button>
                  )}
                  {grid.facets ? (
                    <MasterValueFilter
                      field={field}
                      facets={grid.facets}
                      legacy={filters[field.id]}
                      disabled={filtersDisabled || saving || uncertain}
                    />
                  ) : (
                    onFilterChange && (
                      <MasterColumnFilter
                        field={field}
                        filters={filters}
                        disabled={filtersDisabled || saving || uncertain}
                        onChange={onFilterChange}
                      />
                    )
                  )}
                </div>
                <MasterColumnResize
                  label={field.label}
                  width={sheet.width(field.id)}
                  disabled={!!edit || saving || uncertain}
                  onResize={(width) => sheet.resize(field.id, width)}
                />
              </th>
            ))}
            {editable && <th role="columnheader">Acciones</th>}
          </tr>
        </thead>
        <tbody>
          {displayRows.map((row, rowIndex) => (
            <tr
              key={row.id}
              role="row"
              data-local-new={buffer.newIds.has(row.id) || undefined}
            >
              <th
                scope="row"
                className="master-row-number"
                title={
                  row.source_row_number
                    ? `Fila ${row.source_row_number} del archivo original`
                    : undefined
                }
              >
                <button
                  type="button"
                  className="master-select-row"
                  aria-label={`Seleccionar fila ${rowNumber(row, rowIndex)}`}
                  aria-pressed={
                    grid.selection?.kind === "row" &&
                    grid.selection.row === rowIndex
                  }
                  onClick={() => grid.selectRow(rowIndex)}
                >
                  {rowNumber(row, rowIndex)}
                </button>
                {buffer.newIds.has(row.id) && <small> Nueva</small>}
              </th>
              {columns.map((field, columnIndex) => (
                <MasterGridCell
                  key={field.id}
                  row={row}
                  field={field}
                  style={sheet.style(field.id, columns, false, pins)}
                  pinned={pins.includes(field.id)}
                  rowIndex={rowIndex}
                  columnIndex={columnIndex}
                  number={rowNumber(row, rowIndex)}
                  editable={editable && !protectedField(field)}
                  editing={edit?.row === row.id && edit.field === field.id}
                  selected={
                    (grid.selection?.kind === "row" &&
                      grid.selection.row === rowIndex) ||
                    (grid.selection?.kind === "column" &&
                      grid.selection.column === columnIndex) ||
                    (focus.row === rowIndex && focus.column === columnIndex)
                  }
                  focused={
                    focus.row === rowIndex && focus.column === columnIndex
                  }
                  busy={busy || saving || uncertain}
                  changed={
                    buffer.newIds.has(row.id) ||
                    changes.updates.some(
                      (change) =>
                        change.id === row.id && field.id in change.values,
                    )
                  }
                  onBegin={(replacement) =>
                    begin(rowIndex, columnIndex, replacement)
                  }
                  onChange={(value) => {
                    if (!buffer.setValue(row.id, field.id, value))
                      setError(
                        "El bloque admite hasta 500 filas modificadas o nuevas. Guarda los cambios pendientes antes de continuar.",
                      );
                  }}
                  onFinish={(key, reverse) =>
                    finish(rowIndex, columnIndex, key, reverse)
                  }
                  onCancel={() => {
                    buffer.endEdit(true);
                    setEdit(undefined);
                    focusCell(rowIndex, columnIndex);
                  }}
                  onMove={(event) => move(event, rowIndex, columnIndex)}
                  onFocus={() => {
                    if (focus.row !== rowIndex || focus.column !== columnIndex)
                      buffer.endEdit();
                    grid.setSelection(undefined);
                    setFocus({ row: rowIndex, column: columnIndex });
                  }}
                  onPaste={(event) => paste(event, rowIndex, columnIndex)}
                />
              ))}
              {editable && (
                <td>
                  <button
                    className="secondary"
                    aria-label={`Retirar fila ${rowNumber(row, rowIndex)}`}
                    disabled={
                      busy ||
                      saving ||
                      uncertain ||
                      (!buffer.newIds.has(row.id) &&
                        (buffer.dirty || !onRemove))
                    }
                    onClick={() => {
                      setEdit(undefined);
                      if (buffer.newIds.has(row.id)) buffer.removeLocal(row.id);
                      else setRemove(row.id);
                    }}
                  >
                    <UiIcon name="close" />
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
        {editable && (
          <tfoot>
            <tr>
              <td colSpan={columns.length + 2}>
                <button
                  type="button"
                  className="master-add-row"
                  disabled={busy || saving || uncertain}
                  onClick={addRow}
                >
                  <span aria-hidden="true">＋</span>Agregar fila
                </button>
              </td>
            </tr>
          </tfoot>
        )}
      </table>
      {!buffer.rows.length && (
        <p className="master-empty">
          No hay filas que coincidan con esta consulta.
        </p>
      )}
    </div>
  );
}
