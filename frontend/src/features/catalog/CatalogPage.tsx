import { Link } from "react-router";
import { catalogApi } from "./api";
import {
  type Me,
  type Master,
  type Capability,
} from "../../shared/api/accessClient";
import {
  labels,
  scopeLabel,
  permissionsKey,
} from "../../shared/access/permissions";
import { PageHeading, Denied, LoadState } from "../../shared/ui/feedback";
import { SemanticBadge } from "../../shared/ui/SemanticBadge";
import { useLoad } from "../../shared/hooks/useLoad";
export function CatalogPage({ me }: { me: Me }) {
  const allowed = me.capabilities.some((grant) =>
    grant.capability.startsWith("masters."),
  );
  const list = useLoad(
    JSON.stringify(["catalog", me.user.id, permissionsKey(me)]),
    (signal) =>
      allowed
        ? catalogApi.masters(signal)
        : Promise.resolve({ results: [] } as { results: Master[] }),
  );
  function cards(items: Master[], synthetic: boolean) {
    return (
      <div className="grid">
        {items.map((master) => (
          <section className="card" key={master.id}>
            <SemanticBadge
              label={
                synthetic
                  ? "Referencia sintética"
                  : master.synthetic
                    ? "Sintética"
                    : "Maestra"
              }
              tone={synthetic ? "neutral" : "success"}
              icon="catalog"
            />
            <h3>{master.name}</h3>
            <p>{scopeLabel(master.scope_id, me)}</p>
            {!synthetic && (
              <p>
                Responsables · {master.responsibles?.length ?? "No disponible"}:{" "}
                <strong>
                  {master.responsibles
                    ?.map((person) => person.display_name)
                    .join(", ") ||
                    (master.responsibles
                      ? "Sin responsables designados"
                      : "Designaciones no disponibles")}
                </strong>
              </p>
            )}
            <ul>
              {master.capabilities.map((capability) => (
                <li key={capability}>{labels[capability as Capability]}</li>
              ))}
            </ul>
            {!synthetic &&
            master.available_operations?.includes("masters.read") ? (
              <Link to={`/masters/${master.id}`}>
                Abrir periodos y versiones
              </Link>
            ) : (
              <p className="muted">
                {synthetic
                  ? "Referencia sintética de pruebas; sin operaciones de datos."
                  : "Sin permiso de lectura de esta maestra."}
              </p>
            )}
          </section>
        ))}
      </div>
    );
  }
  return (
    <>
      <PageHeading
        title="Mis maestras"
        detail="Fuentes, borradores y versiones por periodo, con tus permisos actuales."
      />
      {!allowed ? (
        <Denied />
      ) : (
        <>
          <LoadState {...list} />
          {list.error && (
            <button className="secondary" onClick={list.reload}>
              Reintentar maestras
            </button>
          )}
          {list.data && (
            <>
              <section aria-label="Maestras operativas">
                <h2>Maestras</h2>
                {cards(
                  list.data.results.filter((master) => !!master.kind),
                  false,
                )}
                {!list.data.results.some((master) => !!master.kind) && (
                  <p>No tienes maestras operativas visibles.</p>
                )}
              </section>
              {list.data.results.some((master) => !master.kind) && (
                <details>
                  <summary>Referencias sintéticas de pruebas</summary>
                  {cards(
                    list.data.results.filter((master) => !master.kind),
                    true,
                  )}
                </details>
              )}
            </>
          )}
          {list.data?.results.length === 0 && (
            <p>No tienes maestras visibles.</p>
          )}
        </>
      )}
    </>
  );
}
