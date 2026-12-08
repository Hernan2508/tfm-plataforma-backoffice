import { Modal } from "../../shared/ui/Modal";
import { UiIcon } from "../../shared/ui/UiIcon";
import { SemanticBadge } from "../../shared/ui/SemanticBadge";
import type { AuditEvent } from "../../shared/api/accessClient";
import { actionLabel, outcomeLabel } from "./activityLabels";
import { activityDate, outcomePresentation } from "./activityPresentation";
import { ActivityRecordedChanges } from "./ActivityRecordedChanges";
export function ActivityDetail({
  event,
  onClose,
  userContext = false,
}: {
  event: AuditEvent;
  onClose: () => void;
  userContext?: boolean;
}) {
  return (
    <Modal
      className={userContext ? "user-context-modal" : undefined}
      title="Detalle de actividad"
      icon="audit"
      closeLabel="Cerrar detalle de actividad"
      onClose={onClose}
      footer={
        userContext ? (
          <button className="secondary" onClick={onClose}>
            <UiIcon name="close" />
            Cerrar
          </button>
        ) : undefined
      }
    >
      <section className="activity-detail-overview">
        <h3>{actionLabel(event.action)}</h3>
        <SemanticBadge
          label={outcomeLabel(event.outcome)}
          {...outcomePresentation(event.outcome)}
        />
      </section>
      <dl className="activity-event-details activity-detail-data">
        <div>
          <dt>Actor</dt>
          <dd>{event.actor_display_name ?? "Persona no consultable"}</dd>
        </div>
        <div>
          <dt>Destinatario</dt>
          <dd>
            {event.account_display_name ??
              (event.account_id
                ? "Persona no consultable"
                : "Sin destinatario")}
          </dd>
        </div>
        <div>
          <dt>Fecha y hora</dt>
          <dd>{activityDate(event.occurred_at)}</dd>
        </div>
        <div>
          <dt>Zona horaria</dt>
          <dd>Perú (America/Lima)</dd>
        </div>
      </dl>
      <ActivityRecordedChanges event={event} />
      <details className="activity-technical-details">
        <summary>Referencias técnicas</summary>
        <dl className="activity-event-details">
          <dt>Identificador del evento</dt>
          <dd>{event.id}</dd>
          <dt>Código de acción</dt>
          <dd>{event.action}</dd>
          <dt>Código de resultado</dt>
          <dd>{event.outcome}</dd>
          <dt>Referencia de correlación</dt>
          <dd>{event.correlation_id}</dd>
          <dt>Operación registrada por el servidor</dt>
          <dd>{event.operation_id ?? "No registrado"}</dd>
          <dt>ID del actor</dt>
          <dd>{event.actor_id ?? "—"}</dd>
          <dt>ID del destinatario</dt>
          <dd>{event.account_id ?? "—"}</dd>
        </dl>
      </details>
      {!userContext && (
        <div className="activity-detail-actions">
          <button className="secondary" onClick={onClose}>
            Cerrar
          </button>
        </div>
      )}
    </Modal>
  );
}
