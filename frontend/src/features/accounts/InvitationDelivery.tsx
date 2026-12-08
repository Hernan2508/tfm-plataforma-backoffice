import type { components } from "../../contract";
import { SemanticBadge } from "../../shared/ui/SemanticBadge";
import type { IconName } from "../../shared/ui/UiIcon";
import { personalDate } from "../../shared/personalTime";
type Delivery = components["schemas"]["InvitationMailDelivery"];
const statuses: Record<
  Delivery["status"],
  {
    label: string;
    tone: "neutral" | "info" | "warning" | "success";
    icon: IconName;
  }
> = {
  pending: { label: "En cola", tone: "neutral", icon: "clock" },
  retry: { label: "Reintento programado", tone: "warning", icon: "clock" },
  captured: {
    label: "Capturado en buzón de pruebas",
    tone: "info",
    icon: "file",
  },
  failed: { label: "Falló el envío", tone: "warning", icon: "close" },
  sending: { label: "Enviando", tone: "info", icon: "arrow" },
  sent: { label: "Aceptado por Gmail", tone: "success", icon: "check" },
  blocked: { label: "Envío bloqueado", tone: "warning", icon: "lock" },
  uncertain: {
    label: "Resultado no confirmado",
    tone: "warning",
    icon: "help",
  },
};
const problems: Record<string, string> = {
  non_synthetic_recipient:
    "La política de pruebas no admite este destinatario.",
  transport_disabled:
    "El transporte de correo no está habilitado para este envío.",
  credential_rejected: "El servicio rechazó la autenticación del remitente.",
  smtp_tls_rejected: "No pudo establecerse la conexión segura con el servicio.",
  smtp_unavailable: "El servicio de correo no está disponible.",
  smtp_not_accepted: "El servicio no aceptó el mensaje.",
  recipient_rejected: "El servicio rechazó el destinatario.",
  sender_rejected: "El servicio rechazó el remitente.",
  smtp_temporary_refusal: "El servicio rechazó temporalmente el envío.",
  smtp_data_rejected: "El servicio rechazó el mensaje.",
  smtp_outcome_unknown: "No se pudo confirmar el resultado del envío.",
};
export function InvitationDelivery({
  delivery,
}: {
  delivery: Delivery | null | undefined;
}) {
  if (!delivery)
    return <p className="muted">Sin información de envío registrada.</p>;
  const presentation = statuses[delivery.status] ?? {
    label: "Estado de envío no disponible",
    tone: "neutral" as const,
    icon: "clock" as const,
  };
  const label =
    delivery.status === "sent" && delivery.transport !== "gmail"
      ? "Aceptado por el servicio de correo"
      : presentation.label;
  return (
    <section
      className="invitation-delivery"
      aria-label="Último envío de invitación"
    >
      <h5>Último envío de invitación</h5>
      <SemanticBadge {...presentation} label={label} />
      <p className="muted">
        Este estado no acredita llegada al buzón, lectura ni aceptación de la
        invitación.
      </p>
      {delivery.status === "uncertain" && (
        <p className="notice">
          Requiere revisión antes de solicitar otro envío. No se reintentará
          automáticamente.
        </p>
      )}
      {delivery.error_code && (
        <p>
          {problems[delivery.error_code] ??
            "Hay una incidencia registrada en el envío."}
        </p>
      )}
      <dl className="invitation-delivery-data">
        <div>
          <dt>Transporte registrado</dt>
          <dd>
            {delivery.transport === "gmail" ? "Gmail" : "Buzón de pruebas"}
          </dd>
        </div>
        <div>
          <dt>Intentos registrados</dt>
          <dd>{delivery.attempts}</dd>
        </div>
        <div>
          <dt>Solicitud registrada</dt>
          <dd>{personalDate(delivery.created_at)}</dd>
        </div>
        {delivery.attempt_started_at && (
          <div>
            <dt>Último intento</dt>
            <dd>{personalDate(delivery.attempt_started_at)}</dd>
          </div>
        )}
        {delivery.accepted_at &&
          (delivery.status === "sent" || delivery.status === "captured") && (
            <div>
              <dt>
                {delivery.transport === "gmail"
                  ? "Aceptación por Gmail"
                  : "Captura registrada"}
              </dt>
              <dd>{personalDate(delivery.accepted_at)}</dd>
            </div>
          )}
        {delivery.next_attempt_at &&
          (delivery.status === "retry" || delivery.status === "pending") && (
            <div>
              <dt>Próximo intento programado</dt>
              <dd>{personalDate(delivery.next_attempt_at)}</dd>
            </div>
          )}
      </dl>
      <small>Fechas en hora de Lima.</small>
    </section>
  );
}
