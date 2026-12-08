import { UiIcon } from "../../shared/ui/UiIcon";
import { recordCount } from "./workloadFormatting";
import type { components } from "../../contract";

type Distribution = components["schemas"]["WorkloadCounts"];
type SourceDescription = Pick<
  components["schemas"]["WorkloadSource"],
  "name" | "period" | "kind"
>;

export function WorkloadSourceInfo({ source }: { source: SourceDescription }) {
  return (
    <div className="workload-source-info">
      <UiIcon name="shield" />
      <div>
        <span>Backs utilizados</span>
        <strong>{source.name}</strong>
        <small>
          {source.kind === "version"
            ? "Versión publicada"
            : "Fuente registrada"}{" "}
          · Periodo {source.period}
        </small>
      </div>
    </div>
  );
}

export function WorkloadClassificationSummary({
  counts,
  eligible,
  source,
}: {
  counts: Distribution;
  eligible: number;
  source: SourceDescription;
}) {
  const items = [
    { key: "com", label: "COM", icon: "check", tone: "success" },
    { key: "non_com", label: "No COM", icon: "layers", tone: "info" },
    {
      key: "unmatched",
      label: "Sin coincidencia",
      icon: "search",
      tone: "warning",
    },
    {
      key: "ambiguous",
      label: "Coincidencia ambigua",
      icon: "help",
      tone: "error",
    },
  ] as const;
  return (
    <>
      <header className="workload-classification-heading">
        <h3>
          <UiIcon name="flow" /> Clasificación del ZIP
        </h3>
        <p>
          Resumen de todos los registros incorporados, según su Quiebre en Backs
          Agrupados.
        </p>
      </header>
      <dl className="workload-classification-counts">
        {items.map((item) => (
          <div key={item.key} data-tone={item.tone}>
            <dt>
              <UiIcon name={item.icon} />
              {item.label}
            </dt>
            <dd>{recordCount(counts[item.key])}</dd>
          </div>
        ))}
      </dl>
      <p className="workload-eligible">
        <UiIcon name="check" />
        {recordCount(eligible)} recepcionados COM disponibles para descargar por
        back.
      </p>
      <WorkloadSourceInfo source={source} />
    </>
  );
}
