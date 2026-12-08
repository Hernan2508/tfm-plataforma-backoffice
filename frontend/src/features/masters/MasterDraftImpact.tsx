import type { Draft } from "./model";
import { api } from "../../shared/api/accessClient";
import { useState } from "react";
import { useLoad } from "../../shared/hooks/useLoad";
import { LoadState, Pagination } from "../../shared/ui/feedback";
import { SemanticBadge } from "../../shared/ui/SemanticBadge";
import { mastersApi } from "./api";
export function MasterDraftImpact({
  masterId,
  draft,
  context,
  disabled,
  onReload,
}: {
  masterId: string;
  draft: Draft;
  context?: string;
  disabled: boolean;
  onReload: () => Promise<void>;
}) {
  const identity = JSON.stringify([
    context,
    api.sessionGeneration(),
    masterId,
    draft.id,
    draft.revision,
  ]);
  return (
    <ImpactPage
      key={identity}
      identity={identity}
      masterId={masterId}
      draft={draft}
      disabled={disabled}
      onReload={onReload}
    />
  );
}
function ImpactPage({
  masterId,
  draft,
  identity,
  disabled,
  onReload,
}: {
  masterId: string;
  draft: Draft;
  identity: string;
  disabled: boolean;
  onReload: () => Promise<void>;
}) {
  const [page, setPage] = useState(1);
  const loaded = useLoad(
    JSON.stringify(["master-impact", identity, page]),
    (signal) =>
      mastersApi.impact(masterId, draft.id, draft.revision, page, signal),
    { preserveDataWithin: identity, discardStatuses: [404, 409] },
  );
  const data =
    ![401, 403, 404, 409].includes(loaded.status ?? 0) &&
    loaded.data?.master_id === masterId &&
    loaded.data.draft_id === draft.id &&
    loaded.data.revision === draft.revision
      ? loaded.data
      : undefined;
  return (
    <section className="master-impact" aria-label="Uso de las columnas">
      <h3>Uso de las columnas</h3>
      <p className="muted">
        Procesos o reportes asociados a columnas según el inventario de la
        revisión {draft.revision}. Un inventario vacío no descarta usos
        externos.
      </p>
      <LoadState busy={loaded.busy} error={loaded.error} />
      {loaded.status === 409 ? (
        <button
          className="secondary"
          disabled={disabled}
          onClick={() => void onReload().catch(() => {})}
        >
          Actualizar borrador para consultar impacto
        </button>
      ) : (
        loaded.error &&
        !loaded.denied && (
          <button className="secondary" onClick={loaded.reload}>
            Reintentar impacto
          </button>
        )
      )}
      {data && (
        <>
          <p>
            Usos registrados: {data.consumer_count} · Relaciones con columnas:{" "}
            {data.dependency_count} · Incompatibles: {data.incompatible_count}
          </p>
          {data.results.length ? (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Columna</th>
                    <th>Uso registrado</th>
                    <th>Compatibilidad</th>
                  </tr>
                </thead>
                <tbody>
                  {data.results.map((item) => (
                    <tr key={`${item.field_id}:${item.consumer_code}`}>
                      <td>{item.field_label ?? "Campo ausente del esquema"}</td>
                      <td>{item.consumer_code}</td>
                      <td>
                        <SemanticBadge
                          label={
                            item.compatible ? "Compatible" : "Incompatible"
                          }
                          tone={item.compatible ? "success" : "warning"}
                          icon={item.compatible ? "check" : "clock"}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>No hay dependencias registradas en este inventario.</p>
          )}
          <Pagination
            page={page}
            data={data}
            setPage={setPage}
            updating={loaded.busy || loaded.previous}
          />
        </>
      )}
    </section>
  );
}
