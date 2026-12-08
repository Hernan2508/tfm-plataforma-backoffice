import { SemanticBadge } from "../../shared/ui/SemanticBadge";
import { UiIcon } from "../../shared/ui/UiIcon";
import { activityDate, outcomePresentation } from "./activityPresentation";
import type { AuditEvent } from "../../shared/api/accessClient";
import "../../shared/ui/DataTable.css";
import { actionLabel, outcomeLabel } from "./activityLabels";
import {
  ColumnVisibility,
  TableColumnHeader,
  useTableColumns,
} from "../../shared/ui/TableColumns";
const definitions = [
  { id: "date", label: "Fecha", width: 190 },
  { id: "action", label: "Acción", width: 240, essential: true },
  { id: "outcome", label: "Resultado", width: 190 },
  { id: "actor", label: "Actor", width: 240, essential: true },
  { id: "detail", label: "Detalle", width: 180, essential: true },
];
export function ActivityTable({
  events,
  onDetail,
  updating,
  selectedId,
  preferenceIdentity,
  personId,
}: {
  events: AuditEvent[];
  onDetail: (event: AuditEvent) => void;
  updating: boolean;
  selectedId?: string;
  preferenceIdentity?: import("../../shared/ui/TableColumns").TableIdentity;
  personId?: string;
}) {
  const columns = personId
    ? [
        ...definitions.slice(0, -1),
        { id: "account", label: "Destinatario", width: 240, essential: true },
        definitions[definitions.length - 1],
      ]
    : definitions;
  const layout = useTableColumns(columns, preferenceIdentity);
  return (
    <div>
      <ColumnVisibility layout={layout} label="Columnas de actividad" />
      <div className="table-scroll">
        <table
          className="activity-table responsive-table presentation-table"
          role="table"
        >
          <caption>Registro de actividad</caption>
          <thead>
            <tr role="row">
              {columns.map((column) => (
                <TableColumnHeader
                  key={column.id}
                  column={column}
                  layout={layout}
                  resize={false}
                />
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {events.map((event) => (
              <tr
                key={event.id}
                role="row"
                aria-selected={selectedId === event.id || undefined}
              >
                <td
                  role="cell"
                  data-label="Fecha"
                  hidden={!layout.visible("date")}
                >
                  {activityDate(event.occurred_at)}
                </td>
                <td role="cell" data-label="Acción">
                  {actionLabel(event.action)}
                </td>
                <td
                  role="cell"
                  data-label="Resultado"
                  hidden={!layout.visible("outcome")}
                >
                  <SemanticBadge
                    label={outcomeLabel(event.outcome)}
                    {...outcomePresentation(event.outcome)}
                  />
                </td>
                <td role="cell" data-label="Actor">
                  {event.actor_display_name ?? "Persona no consultable"}
                  {personId && event.actor_id === personId && (
                    <small>Persona seleccionada · actor</small>
                  )}
                </td>
                {personId && (
                  <td role="cell" data-label="Destinatario">
                    {event.account_display_name ??
                      (event.account_id
                        ? "Persona no consultable"
                        : "Sin destinatario")}
                    {event.account_id === personId && (
                      <small>Persona seleccionada · destinatario</small>
                    )}
                  </td>
                )}
                <td role="cell" data-label="Detalle">
                  <button
                    type="button"
                    className="secondary activity-detail-button"
                    disabled={updating}
                    aria-label={`Ver detalle de ${actionLabel(event.action)}`}
                    onClick={() => onDetail(event)}
                  >
                    <UiIcon name="eye" />
                    <span>Ver detalle</span>
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
