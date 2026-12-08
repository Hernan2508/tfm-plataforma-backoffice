import { useEffect, useRef, useState } from "react";
import { api, type Me } from "../../shared/api/accessClient";
import { permissionsKey } from "../../shared/access/permissions";
import { useLoad } from "../../shared/hooks/useLoad";
import { PageHeading, LoadState, Notice } from "../../shared/ui/feedback";
import { UiIcon } from "../../shared/ui/UiIcon";
import { mastersApi } from "./api";
import { hasOperation, type Source } from "./model";
import { MasterVersionsTable } from "./MasterVersionsTable";
import { MasterDraftDialog } from "./MasterDraftDialog";
import { MasterPeriodDialog } from "./MasterPeriodDialog";
import { MasterResponsiblesHeader } from "./MasterResponsiblesHeader";
import "./masters.css";
import { MasterBreadcrumbs } from "./MasterBreadcrumbs";
import { MasterComparison } from "./MasterComparison";
import { TableSkeleton } from "../../shared/ui/TableColumns";
import { periodLabel } from "./periods";
export function MasterPage({ id, me }: { id: string; me: Me }) {
  const context = JSON.stringify([
    me.user.id,
    api.sessionGeneration(),
    permissionsKey(me),
    id,
  ]);
  const master = useLoad(
    JSON.stringify(["master", context]),
    (signal) => mastersApi.get(id, signal),
    { preserveDataWithin: context },
  );
  const tree = useLoad(JSON.stringify(["master-periods", context]), (signal) =>
    mastersApi.periods(id, signal),
  );
  const [creation, setCreation] = useState<{
    source?: Source;
    baseVersion?: { id: string; period: string };
  }>();
  const [periodMode, setPeriodMode] = useState<"manual" | "csv">();
  const csvTrigger = useRef<HTMLButtonElement>(null);
  const pendingCsvFocus = useRef<string>(undefined);
  const [tableFeedback, setTableFeedback] = useState<{
    context: string;
    message: string;
  }>();
  const canEdit = !!master.data && hasOperation(master.data, "edit");
  const daily = master.data?.period_granularity === "day";
  const canImport =
    canEdit &&
    !!master.data &&
    hasOperation(master.data, "read") &&
    hasOperation(master.data, "import");
  const creatingUnavailable =
    master.busy ||
    master.previous ||
    !!master.error ||
    tree.busy ||
    !!tree.error ||
    !tree.data;
  const closeCsv = () => {
    pendingCsvFocus.current = context;
    setPeriodMode(undefined);
    master.reload();
    tree.reload();
  };
  const manualAction = (
    <button
      className={
        daily && canImport
          ? "master-action secondary"
          : "master-action master-primary-action"
      }
      disabled={creatingUnavailable}
      onClick={() => setPeriodMode("manual")}
    >
      <UiIcon name="edit" />
      Crear manualmente
    </button>
  );
  const csvAction = canImport && (
    <button
      ref={csvTrigger}
      className="master-action master-period-import-action"
      disabled={creatingUnavailable}
      onClick={() => setPeriodMode("csv")}
    >
      <UiIcon name="upload" />
      Importar CSV
    </button>
  );
  useEffect(() => {
    if (!pendingCsvFocus.current) return;
    const clear = () => {
      pendingCsvFocus.current = undefined;
    };
    if (
      pendingCsvFocus.current !== context ||
      periodMode ||
      !canImport ||
      master.error ||
      tree.error
    ) {
      clear();
      return;
    }
    if (creatingUnavailable) {
      document.addEventListener("pointerdown", clear, true);
      document.addEventListener("keydown", clear, true);
      return () => {
        document.removeEventListener("pointerdown", clear, true);
        document.removeEventListener("keydown", clear, true);
      };
    }
    clear();
    const trigger = csvTrigger.current;
    const active = document.activeElement;
    if (
      trigger?.isConnected &&
      !trigger.disabled &&
      (active === document.body ||
        active === document.querySelector("#content h1"))
    )
      trigger.focus({ preventScroll: true });
  }, [
    canImport,
    context,
    creatingUnavailable,
    master.error,
    periodMode,
    tree.error,
  ]);
  return (
    <div className="masters-page">
      <MasterBreadcrumbs masterId={id} name={master.data?.name} />
      <PageHeading
        title={master.data?.name ?? "Maestra"}
        detail={`Consulta fuentes y versiones por ${daily ? "fecha" : "periodo"} o prepara una nueva revisión sin alterar el historial.`}
      />
      <LoadState {...master} />
      {master.error && (
        <button className="secondary" onClick={master.reload}>
          Reintentar maestra
        </button>
      )}
      {master.data && master.status !== 404 && (
        <>
          <MasterResponsiblesHeader
            master={master.data}
            context={context}
            onChanged={master.reload}
          />
          <section className="card">
            <div className="master-section-heading master-period-heading">
              <h2>{daily ? "Versiones por fecha" : "Versiones por periodo"}</h2>
              {canEdit && (
                <div className="master-period-heading-actions">
                  {daily ? csvAction : manualAction}
                  {daily ? manualAction : csvAction}
                </div>
              )}
            </div>
            {tableFeedback?.context === context && (
              <Notice message={tableFeedback.message} />
            )}
            <LoadState {...tree} />
            {tree.busy && !tree.data && (
              <TableSkeleton
                labels={[
                  daily ? "Fecha del archivo" : "Periodo",
                  "Nombre",
                  "Estado",
                  "Autor",
                  daily ? "Registro" : "Fecha",
                  "Última modificación",
                  "Acciones",
                ]}
              />
            )}
            {tree.error && (
              <button className="secondary" onClick={tree.reload}>
                {daily ? "Reintentar fechas" : "Reintentar periodos"}
              </button>
            )}
            {tree.data && (
              <MasterVersionsTable
                userId={me.user.id}
                master={master.data}
                periods={tree.data}
                context={context}
                onRevision={(baseVersion) => setCreation({ baseVersion })}
                onImportSource={(source) => setCreation({ source })}
                onRemoved={(message) => {
                  setTableFeedback({ context, message });
                  master.reload();
                  tree.reload();
                }}
              />
            )}
          </section>
          {tree.data && hasOperation(master.data, "read") && (
            <MasterComparison
              masterId={id}
              periods={tree.data}
              context={context}
              onReload={tree.reload}
            />
          )}
          {creation && (
            <MasterDraftDialog
              master={master.data}
              context={context}
              source={creation.source}
              baseVersion={creation.baseVersion}
              sources={
                tree.data?.results.flatMap((year) =>
                  year.periods.flatMap((entry) => entry.sources),
                ) ?? []
              }
              onClose={() => {
                setCreation(undefined);
                master.reload();
              }}
              onCreated={() => tree.reload()}
            />
          )}
          {periodMode === "manual" && canEdit && (
            <MasterPeriodDialog
              mode="manual"
              master={master.data}
              context={context}
              onClose={() => {
                setPeriodMode(undefined);
                master.reload();
              }}
              onCreated={tree.reload}
            />
          )}
          {periodMode === "csv" && canImport && (
            <MasterPeriodDialog
              mode="csv"
              master={master.data}
              context={context}
              onClose={closeCsv}
              onRegistered={({ source, observation_summary }) => {
                const spacedRecords =
                  observation_summary?.key_whitespace?.record_count;
                const spacesNotice = spacedRecords
                  ? ` Se ignoraron los espacios al inicio o al final de los campos clave al comparar ${spacedRecords.toLocaleString("es-PE")} ${spacedRecords === 1 ? "registro" : "registros"}.`
                  : "";
                setTableFeedback({
                  context,
                  message: `Fuente registrada. ${source.name} · ${periodLabel(source.period)}.${spacesNotice}`,
                });
                closeCsv();
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
