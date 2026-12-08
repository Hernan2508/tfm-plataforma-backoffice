import { Link } from "react-router";
import type { ReactNode } from "react";
import { workTargetPath, type WorkSummaryState } from "../workspace/public";
import { UiIcon } from "../../shared/ui/UiIcon";

export function HomeSummary({
  state,
  attention,
}: {
  state: WorkSummaryState;
  attention?: ReactNode;
}) {
  const { data, busy, error, reload } = state;
  const hasWork =
    !!data && (data.imports.items.length > 0 || data.drafts.items.length > 0);
  return (
    <section
      className="home-summary"
      aria-label="Resumen de mi espacio"
      aria-busy={busy}
    >
      <div className="home-summary-status" role="status">
        <h2>Panorama actual</h2>
        <span>
          {busy
            ? "Actualizando resumen…"
            : error
              ? "No se pudo actualizar el resumen."
              : "Actualización automática mientras estás en Inicio"}
        </span>
      </div>
      {error && (
        <div className="home-summary-error">
          <p role="alert">
            {data
              ? "No se pudo actualizar; se muestra el último resumen de esta sesión."
              : "No se pudo consultar el resumen."}
          </p>
          <button className="secondary" disabled={busy} onClick={reload}>
            Reintentar resumen
          </button>
        </div>
      )}
      {data ? (
        <dl className="home-totals">
          {(
            [
              ["Maestras con lectura", data.readable_masters_total, "catalog"],
              ["Borradores abiertos", data.drafts.total, "edit"],
              ["Importaciones pendientes", data.imports.total, "upload"],
              ["Versiones publicadas", data.recent_versions.total, "file"],
            ] as const
          ).map(([label, count, icon]) => (
            <div key={label}>
              <dt>
                <span className="home-total-icon" aria-hidden="true">
                  <UiIcon name={icon} />
                </span>
                {label}
              </dt>
              <dd>{count}</dd>
            </div>
          ))}
        </dl>
      ) : busy ? (
        <p className="home-summary-loading" role="status">
          Preparando tu resumen…
        </p>
      ) : null}
      <div className="home-activity-heading">
        <h2>Tu actividad</h2>
        <p>Continúa tu trabajo y consulta lo que requiere atención.</p>
      </div>
      <div className="home-activity-grid">
        <section className="home-pending" aria-label="Continuar mi trabajo">
          <h2>Continúa donde lo dejaste</h2>
          {!data ? (
            <p className="home-empty">
              Tu trabajo se mostrará cuando esté disponible el resumen.
            </p>
          ) : !hasWork ? (
            <p className="home-empty">
              No tienes borradores ni importaciones pendientes. Tus módulos
              siguen disponibles en Accesos de trabajo.
            </p>
          ) : (
            <>
              <ul>
                {data.imports.items.map((item) => (
                  <li key={`import-${item.id}`}>
                    <Link to={workTargetPath(item.target)}>
                      <UiIcon name="upload" />
                      <span>
                        <strong>{item.master_name}</strong>
                        <small>
                          {item.period} ·{" "}
                          {item.is_stale
                            ? "Actualizar revisión de importación"
                            : "Revisar importación pendiente"}
                        </small>
                      </span>
                      <UiIcon name="arrow" />
                    </Link>
                  </li>
                ))}
                {data.drafts.items.map((item) => (
                  <li key={`draft-${item.id}`}>
                    <Link to={workTargetPath(item.target)}>
                      <UiIcon name="edit" />
                      <span>
                        <strong>{item.master_name}</strong>
                        <small>
                          {item.period} ·{" "}
                          {item.validated_revision === item.revision &&
                          item.validation_summary.is_valid
                            ? "Revisión validada: revisar publicación"
                            : "Continuar borrador"}
                        </small>
                      </span>
                      <UiIcon name="arrow" />
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="muted">
                Hasta tres elementos recientes por grupo, según tus permisos
                actuales.
              </p>
            </>
          )}
        </section>
        <div className="home-activity-side">
          {attention}
          <section
            className="home-recent-versions"
            aria-label="Publicaciones recientes"
          >
            <h2>Publicaciones recientes</h2>
            {data?.recent_versions.items.length ? (
              <ul>
                {data.recent_versions.items.map((item) => (
                  <li key={item.id}>
                    <Link to={workTargetPath(item.target)}>
                      <UiIcon name="file" />
                      <span>
                        {item.master_name}
                        <small>
                          {item.period} · Versión {item.version_number}
                        </small>
                      </span>
                      <UiIcon name="arrow" />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="home-empty">
                {data
                  ? "Cuando haya una nueva publicación en tus accesos, aparecerá aquí."
                  : "Las publicaciones se mostrarán cuando esté disponible el resumen."}
              </p>
            )}
          </section>
        </div>
      </div>
    </section>
  );
}
