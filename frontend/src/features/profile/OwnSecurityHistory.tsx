import { useState } from "react";
import { useLoad } from "../../shared/hooks/useLoad";
import { personalDate } from "../../shared/personalTime";
import { LoadState, Pagination } from "../../shared/ui/feedback";
import { SectionHeading } from "../../shared/ui/SectionHeading";
import { profileApi } from "./api";
import { SemanticBadge } from "../../shared/ui/SemanticBadge";
import { UiIcon, type IconName } from "../../shared/ui/UiIcon";
const icons: Record<string, IconName> = {
  login: "user",
  logout: "logout",
  "password.change": "lock",
  "reset.confirm": "lock",
  "invitation.confirm": "check",
  "sessions.revoke": "logout",
  "accounts.sessions.revoke": "shield",
  "sessions.alias.update": "edit",
  "sessions.revoke_selected": "logout",
};
const actions: Record<string, string> = {
  login: "Inicio de sesión",
  logout: "Cierre de sesión",
  "password.change": "Cambio de contraseña",
  "reset.confirm": "Restablecimiento de contraseña",
  "invitation.confirm": "Activación por invitación",
  "sessions.revoke": "Cierre de sesiones",
  "accounts.sessions.revoke": "Cierre administrativo de sesiones",
  "sessions.alias.update": "Cambio de alias de sesión",
  "sessions.revoke_selected": "Cierre de sesiones seleccionadas",
};
const outcomes: Record<string, string> = {
  success: "Completado",
  denied: "Denegado",
  failed: "Fallido",
  authentication_failed: "Autenticación fallida",
  session_expired: "Sesión caducada",
};
export function OwnSecurityHistory({
  context,
  timeZone,
  revision = 0,
}: {
  context: string;
  timeZone: string;
  revision?: number;
}) {
  const [page, setPage] = useState(1);
  const loaded = useLoad(
    JSON.stringify(["own-security-history", context, page, revision]),
    (signal) => profileApi.securityEvents(page, signal),
    { preserveDataWithin: context },
  );
  return (
    <section className="card own-security-history-panel">
      <SectionHeading
        icon="clock"
        title="Mi historial de seguridad"
        detail="Eventos registrados para tu propia cuenta; no incluye administraciones realizadas sobre otras personas."
      />
      <div className="security-load-feedback">
        <LoadState busy={loaded.busy} error={loaded.error} />
      </div>
      {loaded.error && !loaded.denied && (
        <button className="secondary" onClick={loaded.reload}>
          Reintentar historial
        </button>
      )}
      <ul className="own-security-history">
        {loaded.data?.results.map((event) => (
          <li key={event.id}>
            <div className="security-history-heading">
              <span className="security-event-icon">
                <UiIcon name={icons[event.action] ?? "shield"} />
              </span>
              <strong>{actions[event.action] ?? "Evento de seguridad"}</strong>
              <SemanticBadge
                label={outcomes[event.outcome] ?? "Otro resultado"}
                tone={
                  event.outcome === "success"
                    ? "success"
                    : ["denied", "failed", "authentication_failed"].includes(
                          event.outcome,
                        )
                      ? "warning"
                      : "neutral"
                }
                icon={event.outcome === "success" ? "check" : "clock"}
              />
            </div>
            <time dateTime={event.occurred_at}>
              {personalDate(event.occurred_at, timeZone)} · {timeZone}
            </time>
            <details className="security-event-reference">
              <summary>Referencia del evento</summary>
              <dl>
                <div>
                  <dt>Identificador</dt>
                  <dd>{event.id}</dd>
                </div>
                <div>
                  <dt>Acción registrada</dt>
                  <dd>{event.action}</dd>
                </div>
                <div>
                  <dt>Resultado registrado</dt>
                  <dd>{event.outcome}</dd>
                </div>
              </dl>
            </details>
          </li>
        ))}
      </ul>
      {loaded.data && !loaded.data.results.length && (
        <p>No hay eventos de seguridad propios registrados.</p>
      )}
      <Pagination
        page={page}
        data={loaded.data}
        updating={loaded.busy}
        setPage={setPage}
      />
    </section>
  );
}
