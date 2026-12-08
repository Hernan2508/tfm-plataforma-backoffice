import type { components } from "../../contract";
import type { Me } from "../../shared/api/accessClient";
import { personalDate } from "../../shared/personalTime";
import { UiIcon } from "../../shared/ui/UiIcon";
type Session = components["schemas"]["OwnSession"];
const browsers = {
  chrome: "Chrome",
  edge: "Edge",
  firefox: "Firefox",
  safari: "Safari",
  opera: "Opera",
  samsung_internet: "Samsung Internet",
};
const systems = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
  android: "Android",
  ios: "iOS",
  chromeos: "ChromeOS",
};
const devices = { desktop: "Ordenador", mobile: "Móvil", tablet: "Tableta" };
export function OwnSessionFacts({
  session,
  currentSession,
  timeZone,
}: {
  session: Session;
  currentSession: Me["session"];
  timeZone: string;
}) {
  const browser = session.browser_family
    ? browsers[session.browser_family]
    : null;
  const system = session.os_family ? systems[session.os_family] : null;
  return (
    <>
      <div className="session-environment">
        <UiIcon
          name={
            session.device_type === "mobile" || session.device_type === "tablet"
              ? "phone"
              : session.device_type === "desktop"
                ? "monitor"
                : "help"
          }
        />
        <div>
          <strong>
            {browser ?? "Navegador no disponible"} ·{" "}
            {system ?? "Sistema no disponible"}
          </strong>
          <span>
            {session.device_type
              ? `${devices[session.device_type]} · aproximado`
              : "Tipo de dispositivo no disponible"}
          </span>
        </div>
      </div>
      <dl className="session-facts">
        <div>
          <dt>Inicio</dt>
          <dd>{personalDate(session.started_at, timeZone)}</dd>
        </div>
        <div>
          <dt>Última actividad</dt>
          <dd>{personalDate(session.activity_at, timeZone)}</dd>
        </div>
        <div>
          <dt>Dirección IP</dt>
          <dd>
            {typeof session.ip_address === "string" && session.ip_address
              ? session.ip_address
              : "No disponible"}
          </dd>
        </div>
        <div>
          <dt>Ubicación aproximada</dt>
          <dd>{session.approximate_location ?? "No disponible"}</dd>
        </div>
      </dl>
      <details className="session-validity">
        <summary>
          <UiIcon name="clock" />
          Vigencia y límites
        </summary>
        <dl className="session-facts">
          {session.is_current ? (
            <>
              <div>
                <dt>Límite por inactividad</dt>
                <dd>
                  {personalDate(currentSession.idle_expires_at, timeZone)}
                </dd>
              </div>
              <div>
                <dt>Límite absoluto</dt>
                <dd>
                  {personalDate(currentSession.absolute_expires_at, timeZone)}
                </dd>
              </div>
            </>
          ) : (
            <div>
              <dt>Vigencia</dt>
              <dd>{personalDate(session.expires_at, timeZone)}</dd>
            </div>
          )}
        </dl>
      </details>
    </>
  );
}
