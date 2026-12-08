import { api } from "../../shared/api/accessClient";
import { useDelayedLoading } from "../../shared/hooks/useDelayedLoading";
import { ActivityFilterChips } from "./ActivityFilterChips";
import { useEffect, useRef, useState } from "react";
import { auditApi } from "./api";
import { configurationCopy } from "../../shared/access/configurationCopy";
import type { Me } from "../../shared/api/accessClient";
import { can, permissionsKey } from "../../shared/access/permissions";
import { PageHeading, Denied, Pagination } from "../../shared/ui/feedback";
import { useLoad } from "../../shared/hooks/useLoad";
import type { ActivityFilters as Filters } from "./model";
import { recentPeriod, activityQuery, explicitPeriod } from "./activityQueries";
import { ActivityFilters } from "./ActivityFilters";
import { ActivitySummary } from "./ActivitySummary";
import { ActivityTable } from "./ActivityTable";
import { ActivityDetail } from "./ActivityDetail";
import { SectionHeading } from "../../shared/ui/SectionHeading";
import "./activity.css";
import { SavedSearches } from "../../shared/ui/SavedSearches";
import { TableSkeleton } from "../../shared/ui/TableColumns";
import { cleanActivitySearch } from "./savedActivitySearch";
import { ActivityTimeline } from "./ActivityTimeline";
import { ActivityPeriodComparison } from "./ActivityPeriodComparison";
import { UiIcon } from "../../shared/ui/UiIcon";
import "../../shared/ui/ConfigurationActions.css";
export function AuditPage({ me }: { me: Me }) {
  const [filters, setFilters] = useState<Filters>(() => ({
    scope_id: "",
    user_id: "",
    search: "",
    action: "",
    outcome: "",
    ...recentPeriod(7),
  }));
  const [draft, setDraft] = useState(filters);
  const [page, setPage] = useState(1);
  const [view, setView] = useState("table");
  const [grouped, setGrouped] = useState(false);
  const [selection, setSelection] = useState<{ context: string; id: string }>();
  const query = activityQuery(filters);
  const securityKey = JSON.stringify([
    me.user.id,
    me.user.scope_id,
    permissionsKey(me),
    api.sessionGeneration(),
    filters.scope_id,
    filters.user_id,
  ]);
  const retention = { preserveDataWithin: securityKey };
  const resetFocus = useRef<HTMLButtonElement>(null);
  const list = useLoad(
    JSON.stringify(["activity", me.user.id, query, page, permissionsKey(me)]),
    (signal) =>
      can(me, "audit.read")
        ? auditApi.events(activityQuery(filters, page), signal)
        : Promise.resolve(undefined),
    retention,
  );
  const summary = useLoad(
    JSON.stringify(["activity-summary", me.user.id, query, permissionsKey(me)]),
    (signal) =>
      can(me, "audit.read")
        ? auditApi.summary(query, signal)
        : Promise.resolve(undefined),
    retention,
  );
  const apply = (next: Filters) => {
    setSelection(undefined);
    explicitPeriod(next.from, next.to);
    setFilters(next);
    setDraft(next);
    setPage(1);
  };
  const delayedSummary = useDelayedLoading(summary.busy && !summary.data);
  const delayedRecords = useDelayedLoading(list.busy && !list.data);
  const detailContext = JSON.stringify([securityKey, query, page]);
  const selectedEvent =
    selection?.context === detailContext &&
    !list.busy &&
    !list.previous &&
    !list.denied
      ? list.data?.results.find((event) => event.id === selection.id)
      : undefined;
  useEffect(() => {
    if (selection && !selectedEvent) setSelection(undefined);
  }, [selection, selectedEvent]);
  return (
    <>
      <PageHeading
        title={configurationCopy.activity.title}
        detail={configurationCopy.activity.detail}
      />
      {can(me, "audit.read") ? (
        <>
          <ActivityFilters
            me={me}
            value={draft}
            setValue={setDraft}
            onApply={apply}
            summary={summary.data}
          />
          <ActivityFilterChips
            me={me}
            filters={filters}
            onApply={apply}
            resetRef={resetFocus}
          />
          <SavedSearches
            userId={me.user.id}
            feature="activity"
            authorization={permissionsKey(me)}
            current={filters}
            ready={!!summary.data && !summary.denied}
            sanitize={(raw) => cleanActivitySearch(raw, me)}
            onApply={apply}
            disabled={list.denied}
          />
          <ActivityPeriodComparison
            key={`${securityKey}:${query}`}
            filters={filters}
          />
          <div className="activity-panel-frame">
            <div className="activity-panel-feedback">
              {summary.error ? (
                <span role="alert">
                  {summary.error}{" "}
                  <button
                    type="button"
                    className="secondary"
                    onClick={summary.reload}
                  >
                    Reintentar
                  </button>
                </span>
              ) : summary.busy ? (
                <span role="status">
                  {summary.data
                    ? "Actualizando resumen; se muestran cifras anteriores."
                    : delayedSummary
                      ? "Cargando resumen…"
                      : ""}
                </span>
              ) : (
                <span>
                  {summary.previous
                    ? "Se muestran cifras anteriores; reintenta la consulta."
                    : "Resumen y registros del periodo seleccionado."}
                </span>
              )}
            </div>
            <ActivitySummary
              key={`${securityKey}:${summary.denied}`}
              summary={summary.data}
              pending={!summary.data}
              skeleton={delayedSummary}
              updating={!!summary.data && (summary.busy || summary.previous)}
              selectedOutcome={filters.outcome}
              onOutcome={(outcome) => apply({ ...filters, outcome })}
              onAction={(action) => apply({ ...filters, action })}
              onDay={(date) => apply({ ...filters, from: date, to: date })}
            />
          </div>
          <section className="card activity-records" aria-busy={list.busy}>
            <SectionHeading
              icon="audit"
              title="Registros del periodo"
              detail="Consulta cada acción y abre su detalle sin perder tu búsqueda."
            />
            <div
              className="activity-view-controls"
              role="group"
              aria-label="Presentación de actividad"
            >
              <button
                className="secondary configuration-action"
                aria-pressed={view === "table"}
                onClick={() => setView("table")}
              >
                <UiIcon name="matrix" />
                Tabla
              </button>
              <button
                className="secondary configuration-action"
                aria-pressed={view === "timeline"}
                onClick={() => setView("timeline")}
              >
                <UiIcon name="clock" />
                Línea de tiempo
              </button>
              {view === "timeline" && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={grouped}
                    onChange={(event) => setGrouped(event.target.checked)}
                  />
                  Agrupar por operación registrada
                </label>
              )}
            </div>
            <div className="activity-record-feedback">
              {list.error ? (
                <span role="alert">
                  {list.error}{" "}
                  <button className="secondary" onClick={list.reload}>
                    Reintentar registros
                  </button>
                </span>
              ) : list.busy ? (
                <span role="status">
                  {list.data
                    ? "Actualizando; se muestran registros de la consulta anterior."
                    : delayedRecords
                      ? "Cargando registros…"
                      : ""}
                </span>
              ) : list.previous ? (
                <span>
                  Se muestran registros anteriores; reintenta la consulta.
                </span>
              ) : null}
            </div>
            <div
              className={
                delayedRecords
                  ? "activity-record-body is-pending"
                  : "activity-record-body"
              }
            >
              {!list.data && list.busy ? (
                <TableSkeleton
                  labels={["Fecha", "Acción", "Resultado", "Actor", "Detalle"]}
                />
              ) : view === "timeline" ? (
                <ActivityTimeline
                  events={list.data?.results ?? []}
                  grouped={grouped}
                  updating={list.busy || list.previous}
                  onDetail={(event) =>
                    setSelection({ context: detailContext, id: event.id })
                  }
                />
              ) : (
                <ActivityTable
                  selectedId={selectedEvent?.id}
                  preferenceIdentity={{
                    userId: me.user.id,
                    tableId: "activity",
                    authorization: permissionsKey(me),
                  }}
                  events={list.data?.results ?? []}
                  updating={list.busy || list.previous}
                  onDetail={(event) =>
                    setSelection({ context: detailContext, id: event.id })
                  }
                />
              )}
              {list.data &&
                !list.busy &&
                !list.previous &&
                !list.data.results.length && (
                  <p>
                    No encontramos actividad con estos filtros.{" "}
                    <button
                      className="secondary"
                      onClick={() => resetFocus.current?.click()}
                    >
                      Restablecer búsqueda
                    </button>
                  </p>
                )}
            </div>
            <div className="activity-pagination-slot">
              <Pagination
                page={page}
                data={list.data}
                updating={list.busy || list.previous}
                setPage={setPage}
              />
            </div>
          </section>
          {selectedEvent && (
            <ActivityDetail
              event={selectedEvent}
              onClose={() => setSelection(undefined)}
            />
          )}
        </>
      ) : (
        <Denied />
      )}
    </>
  );
}
