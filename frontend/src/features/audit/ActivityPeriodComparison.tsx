import { useId, useState, type FormEvent } from "react";
import { useLoad } from "../../shared/hooks/useLoad";
import { auditApi } from "./api";
import { activityQuery, explicitPeriod } from "./activityQueries";
import type { ActivityFilters } from "./model";
import { outcomeLabel } from "./activityLabels";
import { UiIcon } from "../../shared/ui/UiIcon";
import "../../shared/ui/ConfigurationActions.css";

export function ActivityPeriodComparison({
  filters,
}: {
  filters: ActivityFilters;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [dates, setDates] = useState({
    firstFrom: filters.from,
    firstTo: filters.to,
    secondFrom: filters.from,
    secondTo: filters.to,
  });
  const [queries, setQueries] = useState<{
    first: string;
    second: string;
    dates: typeof dates;
  }>();
  const [error, setError] = useState("");
  const first = useLoad(
    JSON.stringify(["activity-comparison-a", queries]),
    (signal) =>
      queries
        ? auditApi.summary(queries.first, signal)
        : Promise.resolve(undefined),
  );
  const second = useLoad(
    JSON.stringify(["activity-comparison-b", queries]),
    (signal) =>
      queries
        ? auditApi.summary(queries.second, signal)
        : Promise.resolve(undefined),
  );
  function compare(event: FormEvent) {
    event.preventDefault();
    try {
      explicitPeriod(dates.firstFrom, dates.firstTo);
      explicitPeriod(dates.secondFrom, dates.secondTo);
      setError("");
      setQueries({
        first: activityQuery({
          ...filters,
          from: dates.firstFrom,
          to: dates.firstTo,
        }),
        second: activityQuery({
          ...filters,
          from: dates.secondFrom,
          to: dates.secondTo,
        }),
        dates: { ...dates },
      });
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Revisa los periodos.",
      );
    }
  }
  const aData = first.data;
  const bData = second.data;
  const ready =
    queries &&
    !first.busy &&
    !second.busy &&
    !first.error &&
    !second.error &&
    !first.denied &&
    !second.denied &&
    aData &&
    bData;
  const outcomes = [
    ...new Set([
      ...(aData?.by_outcome.map((row) => row.outcome) ?? []),
      ...(bData?.by_outcome.map((row) => row.outcome) ?? []),
    ]),
  ];
  return (
    <section className="card activity-period-comparison">
      <button
        className="secondary configuration-action"
        aria-expanded={open}
        aria-controls={`${id}-panel`}
        onClick={() => setOpen(!open)}
      >
        <UiIcon name="chart" />
        Comparar dos periodos
      </button>
      <div id={`${id}-panel`} hidden={!open}>
        <p>
          Se comparan totales del resumen autorizado con los mismos filtros
          aplicados. Cada periodo admite hasta 31 días; las cifras no se ajustan
          por diferencias de duración.
        </p>
        <form onSubmit={compare}>
          <div className="filters">
            {(
              [
                ["firstFrom", "Inicio del periodo A"],
                ["firstTo", "Fin del periodo A"],
                ["secondFrom", "Inicio del periodo B"],
                ["secondTo", "Fin del periodo B"],
              ] as const
            ).map(([key, label]) => (
              <label key={key} htmlFor={`${id}-${key}`}>
                {label}
                <input
                  id={`${id}-${key}`}
                  type="date"
                  required
                  value={dates[key]}
                  onChange={(event) =>
                    setDates({ ...dates, [key]: event.target.value })
                  }
                />
              </label>
            ))}
          </div>
          <button
            className="configuration-action"
            disabled={first.busy || second.busy}
          >
            <UiIcon name="chart" />
            Comparar resúmenes
          </button>
        </form>
        {(error || first.error || second.error) && (
          <p role="alert">{error || first.error || second.error}</p>
        )}
        {(first.busy || second.busy) && (
          <p role="status">Consultando los dos periodos…</p>
        )}
        {ready && aData && bData && (
          <div className="table-scroll">
            <table className="presentation-table activity-comparison-table">
              <caption>
                A: {queries.dates.firstFrom} a {queries.dates.firstTo} · B:{" "}
                {queries.dates.secondFrom} a {queries.dates.secondTo}
              </caption>
              <thead>
                <tr>
                  <th>Resultado</th>
                  <th>Periodo A</th>
                  <th>Periodo B</th>
                  <th>Diferencia B − A</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th>Total</th>
                  <td>{aData.total}</td>
                  <td>{bData.total}</td>
                  <td>{bData.total - aData.total}</td>
                </tr>
                {outcomes.map((outcome) => {
                  const a =
                    aData.by_outcome.find((row) => row.outcome === outcome)
                      ?.count ?? 0;
                  const b =
                    bData.by_outcome.find((row) => row.outcome === outcome)
                      ?.count ?? 0;
                  return (
                    <tr key={outcome}>
                      <th>{outcomeLabel(outcome)}</th>
                      <td>{a}</td>
                      <td>{b}</td>
                      <td>{b - a}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
