import { Link } from "react-router";
import type { WorkSummaryState } from "../workspace/public";
import { workTargetPath } from "../workspace/public";
import { UiIcon } from "../../shared/ui/UiIcon";
import symbol from "../../shared/assets/bigic-symbol.svg";
import "./HomeWelcome.css";

export function HomeWelcome({
  name,
  summary,
  catalogPath,
}: {
  name: string;
  summary?: WorkSummaryState;
  catalogPath?: string;
}) {
  const data =
    summary && !summary.busy && !summary.error && !summary.previous
      ? summary.data
      : undefined;
  const pending = data?.imports.items[0] ?? data?.drafts.items[0];
  const counts = data
    ? [
        data.drafts.total > 0
          ? `${data.drafts.total} ${data.drafts.total === 1 ? "borrador abierto" : "borradores abiertos"}`
          : "",
        data.imports.total > 0
          ? `${data.imports.total} ${data.imports.total === 1 ? "importación pendiente" : "importaciones pendientes"}`
          : "",
      ].filter(Boolean)
    : [];
  const detail = data
    ? counts.length
      ? `Tienes ${counts.join(" y ")} en tus accesos actuales.`
      : "No hay borradores ni importaciones pendientes en tus accesos actuales."
    : summary?.busy
      ? "Estamos preparando el resumen de tus maestras y operaciones."
      : summary?.error
        ? "El resumen no está disponible. Puedes continuar desde tus módulos autorizados."
        : "Gestiona tus maestras y operaciones desde un solo lugar.";
  return (
    <section
      className="home-welcome home-overview"
      aria-label="Tu resumen de trabajo"
    >
      <div className="home-overview-copy">
        <span className="home-overview-kicker">TU RESUMEN DE TRABAJO</span>
        <span className="home-greeting">Hola, {name}</span>
        <p>{detail}</p>
        <div className="home-overview-actions">
          {pending && (
            <Link
              className="home-overview-primary"
              to={workTargetPath(pending.target)}
            >
              <UiIcon name="arrow" />
              Continuar mi trabajo
            </Link>
          )}
          {catalogPath && (
            <Link
              className={
                pending ? "home-overview-secondary" : "home-overview-primary"
              }
              to={catalogPath}
            >
              <UiIcon name="catalog" />
              Consultar maestras
            </Link>
          )}
        </div>
        <small className="home-overview-note">
          <UiIcon name="shield" />
          Información según tus permisos vigentes
        </small>
      </div>
      <div className="home-overview-art" aria-hidden="true">
        <div className="home-art-halo" />
        <svg className="home-art-connections" viewBox="0 0 320 240" fill="none">
          <path
            d="M66 72H158V122H264M158 122V193H243"
            stroke="currentColor"
            strokeWidth="2"
            strokeDasharray="5 6"
          />
          <circle cx="158" cy="72" r="5" fill="currentColor" />
          <circle cx="243" cy="193" r="5" fill="currentColor" />
        </svg>
        <div className="home-art-table">
          <span className="home-art-card-top">
            <UiIcon name="matrix" />
            <i />
          </span>
          <div className="home-art-cells">
            {Array.from({ length: 9 }, (_, i) => (
              <i key={i} />
            ))}
          </div>
        </div>
        <div className="home-art-document">
          <UiIcon name="file" />
          <i />
          <i />
          <i />
        </div>
        <div className="home-art-brand">
          <img src={symbol} alt="" />
        </div>
        <div className="home-art-check">
          <UiIcon name="check" />
        </div>
      </div>
    </section>
  );
}
