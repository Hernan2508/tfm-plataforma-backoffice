import type { components } from "../../contract";
import { UiIcon } from "../../shared/ui/UiIcon";
import {
  csvObservationGuidance,
  csvObservationTitle,
  groupCsvExamples,
  type CsvObservationGroup,
  type CsvObservationSummary,
} from "./csvObservationPresentation";

type CsvCounts = {
  row_count: number;
  error_count: number;
  warning_count: number;
};

const formatCount = new Intl.NumberFormat("es-PE");
const quantity = (count: number, singular: string, plural: string) =>
  `${formatCount.format(count)} ${count === 1 ? singular : plural}`;

function CsvReviewCounts({
  counts,
  groups,
  summary,
}: {
  counts: CsvCounts;
  groups: CsvObservationGroup[];
  summary?: CsvObservationSummary;
}) {
  const issues = [
    {
      severity: "error",
      title: "Errores",
      icon: "close",
      count: counts.error_count,
      types: summary?.error_type_count,
      records: summary?.error_record_count,
    },
    {
      severity: "warning",
      title: "Avisos",
      icon: "help",
      count: counts.warning_count,
      types: summary?.warning_type_count,
      records: summary?.warning_record_count,
    },
  ] as const;
  return (
    <dl className="master-period-counts">
      <div>
        <dt>
          <UiIcon name="matrix" /> Registros leídos
        </dt>
        <dd className="master-csv-record-total">
          {formatCount.format(counts.row_count)}
        </dd>
      </div>
      {issues.map(({ severity, title, icon, count, types, records }) => {
        const visibleTypes = groups.filter(
          (group) => group.severity === severity,
        ).length;
        return (
          <div key={severity} data-tone={count ? severity : undefined}>
            <dt>
              <UiIcon name={icon} /> {title}
            </dt>
            <dd>
              {types !== undefined ? (
                <strong>{quantity(types, "tipo", "tipos")}</strong>
              ) : visibleTypes > 0 ? (
                <strong>
                  {quantity(
                    visibleTypes,
                    "tipo en la muestra",
                    "tipos en la muestra",
                  )}
                </strong>
              ) : null}
              <span>
                {records === undefined
                  ? quantity(count, "ocurrencia", "ocurrencias")
                  : quantity(records, "registro", "registros")}
              </span>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function CsvObservationDetails({
  groups,
  summary,
  daily,
}: {
  groups: CsvObservationGroup[];
  summary?: CsvObservationSummary;
  daily: boolean;
}) {
  if (!groups.length) return null;
  return (
    <div className="master-csv-observations">
      <p className="master-csv-result-message">
        {summary
          ? `${quantity(summary.affected_record_count, "registro afectado", "registros afectados")} en total. Un registro puede tener más de una observación.`
          : "Los tipos y detalles proceden de una muestra. Los totales cuentan ocurrencias y un registro puede acumular varias."}
      </p>
      <ul
        className="master-period-issues"
        aria-label="Observaciones del archivo"
      >
        {groups.map((group) => (
          <li
            key={`${group.severity}:${group.code}`}
            data-tone={group.severity}
          >
            <details>
              <summary>
                <span className="master-csv-observation-icon">
                  <UiIcon
                    name={group.severity === "error" ? "close" : "help"}
                  />
                </span>
                <span className="master-csv-observation-title">
                  <strong>{csvObservationTitle(group, daily)}</strong>
                  <small>
                    {group.severity === "error" ? "Error" : "Aviso"}
                  </small>
                </span>
                <span className="master-csv-observation-badge">
                  {group.record_count === undefined
                    ? `${quantity(group.occurrence_count, "ocurrencia", "ocurrencias")} en la muestra`
                    : quantity(group.record_count, "registro", "registros")}
                </span>
                <span className="master-csv-observation-chevron">
                  <UiIcon name="chevron" />
                </span>
              </summary>
              <div className="master-csv-observation-detail">
                <p>{csvObservationGuidance(group.code, daily)}</p>
                <dl>
                  {group.row_numbers.length > 0 && (
                    <div>
                      <dt>Ejemplos de filas</dt>
                      <dd>
                        {group.row_numbers
                          .map((row) => formatCount.format(row))
                          .join(", ")}
                      </dd>
                    </div>
                  )}
                  {group.fields.length > 0 && (
                    <div>
                      <dt>Columnas de ejemplo</dt>
                      <dd>{group.fields.join(", ")}</dd>
                    </div>
                  )}
                  <div>
                    <dt>
                      {group.code === "duplicate_key"
                        ? "Repeticiones adicionales"
                        : group.code === "blank_value"
                          ? "Celdas vacías"
                          : group.code === "required_key_blank"
                            ? "Celdas clave vacías"
                            : group.code === "required_field_blank"
                              ? "Celdas obligatorias vacías"
                              : "Ocurrencias"}
                      {group.record_count === undefined ? " en la muestra" : ""}
                    </dt>
                    <dd>{formatCount.format(group.occurrence_count)}</dd>
                  </div>
                </dl>
                {(group.row_numbers.length > 0 || group.fields.length > 0) && (
                  <small>
                    Se muestran hasta{" "}
                    {group.row_numbers.length > 0 && group.fields.length > 0
                      ? "10 filas y 10 columnas"
                      : group.row_numbers.length > 0
                        ? "10 filas"
                        : "10 columnas"}{" "}
                    de ejemplo.
                  </small>
                )}
              </div>
            </details>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CsvKeyWhitespace({
  metadata,
}: {
  metadata: CsvObservationSummary["key_whitespace"];
}) {
  if (!metadata?.record_count) return null;
  return (
    <aside
      className="master-csv-information"
      aria-label="Espacios en campos clave"
    >
      <span className="master-csv-information-icon">
        <UiIcon name="help" />
      </span>
      <div>
        <h4>Espacios al inicio o al final en campos clave</h4>
        <p>
          {quantity(metadata.record_count, "registro", "registros")} ·{" "}
          {quantity(metadata.cell_count, "celda", "celdas")}. Las claves que
          sólo difieren en estos espacios se consideran iguales. Los valores
          originales se conservan.
        </p>
        {(metadata.row_numbers.length > 0 || metadata.fields.length > 0) && (
          <small>
            {metadata.row_numbers.length > 0 &&
              `Filas de ejemplo: ${metadata.row_numbers.map((row) => formatCount.format(row)).join(", ")}. `}
            {metadata.fields.length > 0 &&
              `Columnas de ejemplo: ${metadata.fields.join(", ")}.`}
          </small>
        )}
      </div>
    </aside>
  );
}

export function MasterCsvReview({
  result,
  daily = false,
}: {
  result: components["schemas"]["MasterCsvSourceRegistrationPending"];
  daily?: boolean;
}) {
  const rejected = result.status === "rejected";
  const summary = result.observation_summary ?? undefined;
  const groups = summary?.groups ?? groupCsvExamples(result.diagnostics);
  return (
    <section
      className={`master-period-result${rejected ? " master-period-result--rejected" : ""}`}
      aria-label="Resultado de la revisión"
    >
      <div className="master-csv-result-header">
        <div className="master-csv-section-heading">
          <span className="master-csv-section-icon">
            <UiIcon name={rejected ? "close" : "audit"} />
          </span>
          <div>
            <h3>
              {rejected
                ? "La fuente no se registró"
                : "Revisa los avisos del archivo"}
            </h3>
            <p role={rejected ? "alert" : undefined}>
              {rejected
                ? "Corrige las observaciones y selecciona el CSV actualizado."
                : "Revisa estos avisos antes de decidir si quieres registrar el archivo."}
            </p>
          </div>
        </div>
        <CsvReviewCounts
          counts={result.summary}
          groups={groups}
          summary={summary}
        />
      </div>
      <CsvKeyWhitespace metadata={summary?.key_whitespace} />
      <CsvObservationDetails groups={groups} summary={summary} daily={daily} />
    </section>
  );
}
