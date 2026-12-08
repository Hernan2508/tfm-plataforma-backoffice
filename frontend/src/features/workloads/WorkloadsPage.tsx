import { useState } from "react";
import { useLoad } from "../../shared/hooks/useLoad";
import { LoadState, PageHeading } from "../../shared/ui/feedback";
import { UiIcon } from "../../shared/ui/UiIcon";
import { api } from "../../shared/api/accessClient";
import { loads } from "./client";
import { WorkloadLoadFiles } from "./WorkloadLoadFiles";
import { WorkloadNavigation } from "./WorkloadNavigation";
import { workloadDate, workloadDay } from "./workloadFormatting";
import "./pretemporal.css";

export default function WorkloadsPage() {
  const [page, setPage] = useState(1);
  const loaded = useLoad(
    JSON.stringify(["workload-loads", page, api.sessionGeneration()]),
    (signal) => loads(page, signal),
  );
  const days = [
    ...new Set(
      loaded.data?.results.map((item) => workloadDay(item.created_at)) ?? [],
    ),
  ];
  return (
    <div className="pretemporal-page workloads-page">
      <WorkloadNavigation />
      <PageHeading
        title="Cargas de Trabajo"
        detail="Consulta los cruces de tus cargas de Pretemporal y descarga sus recepcionados COM por back."
      />
      <section className="pretemporal-toolbar">
        <div>
          <h2>
            <UiIcon name="layers" /> Cargas disponibles
          </h2>
          <p>
            Tus ZIP de Pretemporal aparecen aquí automáticamente. Abre una carga
            para consultar el cruce con Backs Agrupados y sus archivos.
          </p>
        </div>
      </section>
      <LoadState busy={loaded.busy} error={loaded.error} />
      {loaded.error && (
        <button className="secondary" onClick={loaded.reload}>
          <UiIcon name="undo" /> Volver a consultar cargas de trabajo
        </button>
      )}
      {loaded.data?.count === 0 && (
        <div className="pretemporal-history pretemporal-empty">
          <UiIcon name="file" />
          <h3>Todavía no tienes cargas de Pretemporal</h3>
          <p>
            Los ZIP que incorpores en Pretemporal aparecerán aquí para consultar
            sus cruces y descargar los archivos por back.
          </p>
        </div>
      )}
      {days.map((day) => {
        const items = loaded.data!.results.filter(
          (item) => workloadDay(item.created_at) === day,
        );
        return (
          <section
            key={day}
            className="workload-day"
            aria-label={`Cargas del ${workloadDate(items[0].created_at)}`}
          >
            <h2>
              <UiIcon name="calendar" />
              {workloadDate(items[0].created_at)}
            </h2>
            {items.map((item) => (
              <WorkloadLoadFiles key={item.id} summary={item} />
            ))}
          </section>
        );
      })}
      {loaded.data && loaded.data.count > 20 && (
        <div className="pretemporal-pager">
          <button
            className="secondary"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            Anterior
          </button>
          <span>Cargas de trabajo · página {page}</span>
          <button
            className="secondary"
            disabled={page * 20 >= loaded.data.count}
            onClick={() => setPage(page + 1)}
          >
            Siguiente
          </button>
        </div>
      )}
    </div>
  );
}
