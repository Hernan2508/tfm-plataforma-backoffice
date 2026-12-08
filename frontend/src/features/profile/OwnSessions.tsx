import "../../shared/ui/ConfigurationActions.css";
import { useEffect, useState } from "react";
import type { components } from "../../contract";
import { api, errorOf, type Me } from "../../shared/api/accessClient";
import { useLoad } from "../../shared/hooks/useLoad";
import { Form } from "../../shared/ui/forms";
import { LoadState, Pagination } from "../../shared/ui/feedback";
import { SectionHeading } from "../../shared/ui/SectionHeading";
import { Modal } from "../../shared/ui/Modal";
import { personalDate } from "../../shared/personalTime";
import { profileApi } from "./api";
import { UiIcon } from "../../shared/ui/UiIcon";
import { SemanticBadge } from "../../shared/ui/SemanticBadge";
import { SessionAlias } from "./SessionAlias";
import { OwnSessionFacts } from "./OwnSessionFacts";
type Session = components["schemas"]["OwnSession"];
const isExpired = (session: Session) =>
  !!session.expires_at && Date.parse(session.expires_at) <= Date.now();
const isClosed = (session: Session) =>
  !!session.revoked_at || isExpired(session);
type OwnSessionsProps = {
  context: string;
  timeZone: string;
  clearSession: (message: string) => void;
  notify: (message: string) => Promise<unknown>;
  currentSession: Me["session"];
};
export function OwnSessions(props: OwnSessionsProps) {
  return (
    <OwnSessionsContent
      key={JSON.stringify([props.context, api.sessionGeneration()])}
      {...props}
    />
  );
}
function OwnSessionsContent({
  context,
  timeZone,
  clearSession,
  notify,
  currentSession,
}: OwnSessionsProps) {
  const [page, setPage] = useState(1);
  const loaded = useLoad(
    JSON.stringify(["own-sessions", context, page]),
    (signal) => profileApi.sessions(page, signal),
    { preserveDataWithin: context },
  );
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState<Session[]>();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (loaded.denied) {
      setSelected([]);
      setPreview(undefined);
      setConfirmed(false);
    }
  }, [loaded.denied]);
  const includesCurrent =
    preview?.some((session) => session.is_current) ?? false;
  async function revoke() {
    if (!preview || !confirmed || busy || loaded.denied || !loaded.data) return;
    setBusy(true);
    setError("");
    const generation = api.sessionGeneration();
    try {
      const result = await profileApi.revokeSelected({
        session_ids: preview.map((row) => row.id),
        include_current: includesCurrent,
        confirm: true,
      });
      if (generation !== api.sessionGeneration()) return;
      if (result.current_revoked) {
        clearSession(
          "Has cerrado esta sesión junto con las seleccionadas. Inicia sesión de nuevo.",
        );
        return;
      }
      setSelected([]);
      setPreview(undefined);
      setConfirmed(false);
      loaded.reload();
      try {
        await notify(
          `Sesiones cerradas: ${result.revoked}. Ya cerradas: ${result.already_closed}.`,
        );
      } catch {
        setError(
          "El cierre se completó, pero no se pudo actualizar la campana. No repitas la operación.",
        );
      }
    } catch (reason) {
      if (generation === api.sessionGeneration()) {
        setError(errorOf(reason));
        setPreview(undefined);
        setConfirmed(false);
        loaded.reload();
      }
    } finally {
      if (generation === api.sessionGeneration()) setBusy(false);
    }
  }
  return (
    <section className="card own-sessions">
      <SectionHeading
        icon="shield"
        title="Sesiones activas"
        detail="Consulta tus accesos vigentes. Puedes seleccionar hasta 20 sesiones de esta página para cerrarlas."
      />
      <div className="security-load-feedback">
        <LoadState busy={loaded.busy} error={loaded.error} />
      </div>
      <details className="session-data-help">
        <summary>
          <UiIcon name="help" />
          Sobre los datos de sesión
        </summary>
        <p>
          Los datos de conexión se registran al iniciar sesión; la IP no se
          actualiza con cada actividad. El navegador, sistema y dispositivo son
          aproximados. Las sesiones anteriores pueden no tener estos datos. El
          alias es privado y no verifica el dispositivo. La IP y la ubicación se
          muestran solo si están disponibles; la configuración actual puede no
          proporcionar la IP. No se deduce una ubicación.
        </p>
      </details>
      {loaded.error && !loaded.denied && (
        <button
          className="secondary profile-secondary-action"
          onClick={loaded.reload}
        >
          Reintentar sesiones
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {loaded.data && (
        <>
          <ul className="own-session-list">
            {loaded.data.results.map((session) => (
              <li key={session.id}>
                <div className="session-card-heading">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={selected.includes(session.id)}
                      disabled={
                        busy ||
                        loaded.busy ||
                        isClosed(session) ||
                        (!selected.includes(session.id) &&
                          selected.length >= 20)
                      }
                      onChange={(event) => {
                        setPreview(undefined);
                        setSelected(
                          event.target.checked
                            ? [...selected, session.id]
                            : selected.filter((id) => id !== session.id),
                        );
                      }}
                    />
                    {session.alias ?? "Sesión sin alias"}
                  </label>
                  {session.is_current && (
                    <SemanticBadge
                      label="Esta sesión"
                      tone="info"
                      icon="shield"
                    />
                  )}
                  {isClosed(session) && (
                    <SemanticBadge
                      label={session.revoked_at ? "Cerrada" : "Caducada"}
                      tone="neutral"
                      icon="clock"
                    />
                  )}
                </div>
                <OwnSessionFacts
                  session={session}
                  currentSession={currentSession}
                  timeZone={timeZone}
                />
                <div className="session-card-actions">
                  <SessionAlias
                    key={`${session.id}:${session.alias}`}
                    session={session}
                    disabled={busy || loaded.busy}
                    onReload={loaded.reload}
                    onSaved={async () => {
                      loaded.reload();
                      try {
                        await notify("Alias de sesión guardado.");
                      } catch {
                        setError(
                          "El alias se guardó, pero no se pudo actualizar la campana. No repitas la operación.",
                        );
                      }
                    }}
                  />
                  <button
                    className="secondary profile-secondary-action"
                    disabled={busy || loaded.busy || isClosed(session)}
                    aria-label={`Cerrar sesión ${session.alias ?? "sin alias"}`}
                    onClick={() => {
                      setPreview([session]);
                      setConfirmed(false);
                    }}
                  >
                    <UiIcon name="logout" />
                    Cerrar sesión
                  </button>
                </div>
              </li>
            ))}
          </ul>
          {!loaded.data.results.length && (
            <p>No hay sesiones propias para mostrar.</p>
          )}
          <p>
            {selected.length} sesiones seleccionadas en esta página · Fechas:{" "}
            {timeZone}
          </p>
          <button
            className="secondary profile-secondary-action"
            disabled={!selected.length || busy || loaded.busy}
            onClick={() => {
              const rows =
                loaded.data?.results.filter(
                  (session) =>
                    selected.includes(session.id) && !isClosed(session),
                ) ?? [];
              if (!rows.length) {
                setSelected([]);
                setError(
                  "Las sesiones seleccionadas ya no tienen vigencia informada. Actualiza la lista.",
                );
                return;
              }
              setPreview(rows);
              setConfirmed(false);
            }}
          >
            <UiIcon name="eye" />
            Revisar cierre de sesiones
          </button>
          <Pagination
            page={page}
            data={loaded.data}
            disabled={busy}
            updating={loaded.busy}
            setPage={(next) => {
              setSelected([]);
              setPreview(undefined);
              setPage(next);
            }}
          />
        </>
      )}
      <details className="own-sessions-revoke-all">
        <summary>
          <UiIcon name="logout" />
          Cerrar todas mis sesiones
        </summary>
        <p>
          Cierra todas tus sesiones, incluida esta. Guarda antes tus cambios
          pendientes.
        </p>
        <Form
          className="profile-sessions-closeall"
          submitIcon="logout"
          text="Cerrar todas mis sesiones"
          success={false}
          disabled={busy}
          submit={async () => {
            setBusy(true);
            const generation = api.sessionGeneration();
            try {
              await profileApi.revokeOwn();
              if (generation === api.sessionGeneration())
                clearSession("Todas tus sesiones han sido cerradas.");
            } finally {
              if (generation === api.sessionGeneration()) setBusy(false);
            }
          }}
        >
          <label className="check">
            <input type="checkbox" required />
            Confirmo el cierre de todas mis sesiones
          </label>
        </Form>
      </details>
      {preview && !loaded.denied && loaded.data && (
        <Modal
          className="security-session-modal"
          icon="shield"
          busy={busy}
          title="Revisar cierre de sesiones propias"
          onClose={() => {
            if (!busy) setPreview(undefined);
          }}
          footer={
            <div className="profile-section-actions">
              <button
                className="secondary profile-secondary-action"
                disabled={busy}
                onClick={() => setPreview(undefined)}
              >
                <UiIcon name="close" />
                Cancelar
              </button>
              <button
                className="danger configuration-action"
                disabled={!confirmed || busy}
                onClick={() => void revoke()}
              >
                <UiIcon name="logout" />
                {busy ? "Cerrando…" : "Confirmar cierre seleccionado"}
              </button>
            </div>
          }
        >
          <p>
            Se solicitará el cierre únicamente de estas {preview.length}{" "}
            sesiones; el servidor comprobará su estado al confirmar.
          </p>
          <ul>
            {preview.map((session) => (
              <li key={session.id}>
                {session.alias ?? "Sesión sin alias"} ·{" "}
                {personalDate(session.started_at, timeZone)}
                {session.is_current ? " · Esta sesión" : ""}
              </li>
            ))}
          </ul>
          {includesCurrent && (
            <p className="notice">
              Incluye esta sesión: al confirmar saldrás de la plataforma. Guarda
              previamente tus cambios pendientes.
            </p>
          )}
          <label className="check">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            Confirmo el cierre de las sesiones seleccionadas
            {includesCurrent ? ", incluida esta" : ""}
          </label>
        </Modal>
      )}
    </section>
  );
}
