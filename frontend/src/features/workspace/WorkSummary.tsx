import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useCallback,
  type ReactNode,
} from "react";
import { Link } from "react-router";
import type { components } from "../../contract";
import { api } from "../../shared/api/accessClient";
import { useLoad } from "../../shared/hooks/useLoad";
import { UiIcon } from "../../shared/ui/UiIcon";
export type MasterHomeSummary = components["schemas"]["MasterHomeSummary"];
export const workSummaryApi = {
  get: (signal?: AbortSignal) =>
    api.request<MasterHomeSummary>(
      "/masters/home-summary",
      "GET",
      undefined,
      signal,
    ),
};
function useWorkSummary(context: string) {
  const loaded = useLoad(
    JSON.stringify(["master-home-summary", context]),
    (signal) => workSummaryApi.get(signal),
    { preserveDataWithin: context },
  );
  const request = useRef({
    busy: true,
    last: Date.now(),
    reload: loaded.reload,
  });
  useEffect(() => {
    request.current.busy = loaded.busy;
    request.current.reload = loaded.reload;
  }, [loaded.busy, loaded.reload]);
  const refresh = useCallback((force = false) => {
    const current = request.current;
    if (current.busy || (!force && Date.now() - current.last < 2000)) return;
    current.last = Date.now();
    current.busy = true;
    current.reload();
  }, []);
  return { ...loaded, refresh, reload: () => refresh(true) };
}
export type WorkSummaryState = ReturnType<typeof useWorkSummary>;
const WorkContext = createContext<WorkSummaryState | null>(null);
export function WorkSummaryProvider({
  context,
  children,
}: {
  context: string;
  children: ReactNode;
}) {
  const state = useWorkSummary(context);
  return <WorkContext.Provider value={state}>{children}</WorkContext.Provider>;
}
export function useWorkSummaryState() {
  const state = useContext(WorkContext);
  if (!state) throw new Error("WorkSummaryProvider requerido");
  return state;
}
type Target =
  | components["schemas"]["DraftWorkTarget"]
  | components["schemas"]["ImportWorkTarget"]
  | components["schemas"]["VersionWorkTarget"];
export function workTargetPath(target: Target) {
  const master = encodeURIComponent(target.master_id);
  switch (target.kind) {
    case "draft":
      return `/masters/${master}/drafts/${encodeURIComponent(target.draft_id)}`;
    case "import":
      return `/masters/${master}/drafts/${encodeURIComponent(target.draft_id)}/imports/${encodeURIComponent(target.import_id)}`;
    case "version":
      return `/masters/${master}/versions/${encodeURIComponent(target.version_id)}/view`;
  }
}
export function MyWorkSummary({ onNavigate }: { onNavigate: () => void }) {
  const state = useWorkSummaryState();
  const data = state.data;
  const refresh = state.refresh;
  useEffect(() => {
    refresh();
  }, [refresh]);
  return (
    <div className="my-work-summary" aria-label="Mi trabajo">
      {state.busy && !data ? (
        <p role="status">Cargando tu trabajo…</p>
      ) : state.error && !data ? (
        <>
          <p role="alert">No se pudo consultar tu trabajo.</p>
          <button className="secondary" onClick={state.reload}>
            Reintentar mi trabajo
          </button>
        </>
      ) : (
        data && (
          <>
            <div className="my-work-status" role="status">
              {state.busy
                ? "Actualizando tu trabajo…"
                : state.error
                  ? "No se pudo actualizar; se muestra la última consulta de esta sesión."
                  : "Trabajo autorizado en la última consulta"}
            </div>
            <button
              className="secondary"
              disabled={state.busy}
              onClick={state.reload}
            >
              <UiIcon name="clock" />
              Actualizar mi trabajo
            </button>
            {!data.drafts.total && !data.imports.total ? (
              <p>
                No tienes borradores ni importaciones pendientes. Puedes seguir
                navegando por tus páginas autorizadas.
              </p>
            ) : (
              <>
                <h3>Borradores abiertos · {data.drafts.total}</h3>
                <ul>
                  {data.drafts.items.map((item) => (
                    <li key={item.id}>
                      <Link
                        to={workTargetPath(item.target)}
                        onClick={onNavigate}
                      >
                        <UiIcon name="edit" />
                        <span>
                          {item.master_name}
                          <small>
                            {item.period} ·{" "}
                            {item.validated_revision === item.revision &&
                            item.validation_summary.is_valid
                              ? "Validado"
                              : "En preparación"}{" "}
                            ·{" "}
                            {item.relationship === "creator"
                              ? "Creado por ti"
                              : "Responsable"}
                          </small>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
                <h3>Importaciones pendientes · {data.imports.total}</h3>
                <ul>
                  {data.imports.items.map((item) => (
                    <li key={item.id}>
                      <Link
                        to={workTargetPath(item.target)}
                        onClick={onNavigate}
                      >
                        <UiIcon name="upload" />
                        <span>
                          {item.master_name}
                          <small>
                            {item.period} ·{" "}
                            {item.is_stale
                              ? "Revisión desactualizada: abre para revisar"
                              : "Pendiente de revisión"}
                          </small>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
                <p>
                  Hasta tres elementos recientes por grupo. Los totales incluyen
                  todo tu trabajo autorizado.
                </p>
              </>
            )}
          </>
        )
      )}
    </div>
  );
}
