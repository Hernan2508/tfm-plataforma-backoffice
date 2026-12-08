import type { AuditEvent } from "../../shared/api/accessClient";
import { SemanticBadge } from "../../shared/ui/SemanticBadge";
import { actionLabel, outcomeLabel } from "./activityLabels";
import { activityDate, outcomePresentation } from "./activityPresentation";
import { UiIcon } from "../../shared/ui/UiIcon";
import "../../shared/ui/ConfigurationActions.css";

export function ActivityTimeline({
  events,
  grouped,
  updating,
  onDetail,
}: {
  events: AuditEvent[];
  grouped: boolean;
  updating: boolean;
  onDetail: (event: AuditEvent) => void;
}) {
  const groups = new Map<string, AuditEvent[]>();
  events.forEach((event) => {
    const key =
      grouped && event.operation_id
        ? `operation:${event.operation_id}`
        : `event:${event.id}`;
    groups.set(key, [...(groups.get(key) ?? []), event]);
  });
  return (
    <div className="activity-timeline">
      <p className="muted">
        Solo se muestran los registros de esta página autorizada. Una operación
        puede continuar en otras páginas. Solo se agrupan identificadores de
        operación del servidor; los eventos sin ese dato permanecen separados.
      </p>
      <ol aria-label="Línea de tiempo de actividad">
        {[...groups].map(([key, entries]) => (
          <li key={key}>
            {grouped && key.startsWith("operation:") && (
              <p className="activity-operation-title">
                Operación registrada · {entries.length}{" "}
                {entries.length === 1
                  ? "registro cargado"
                  : "registros cargados"}
                <small>Referencia: {entries[0].operation_id}</small>
              </p>
            )}
            {entries.map((event) => (
              <article key={event.id}>
                <time dateTime={event.occurred_at}>
                  {activityDate(event.occurred_at)}
                </time>
                <h3>{actionLabel(event.action)}</h3>
                <SemanticBadge
                  label={outcomeLabel(event.outcome)}
                  {...outcomePresentation(event.outcome)}
                />
                <p>{event.actor_display_name ?? "Persona no consultable"}</p>
                <button
                  className="secondary configuration-action"
                  disabled={updating}
                  onClick={() => onDetail(event)}
                  aria-label={`Ver detalle de ${actionLabel(event.action)}`}
                >
                  <UiIcon name="eye" />
                  Ver detalle
                </button>
              </article>
            ))}
          </li>
        ))}
      </ol>
    </div>
  );
}
