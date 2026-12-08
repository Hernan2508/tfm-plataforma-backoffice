import type { components } from "../../contract";
import { dailyDateGuidance, importGuidance } from "./importGuidance";

export type CsvObservationGroup = Omit<
  components["schemas"]["MasterImportObservationGroup"],
  "record_count"
> & {
  record_count?: number;
};

export type CsvObservationSummary =
  components["schemas"]["MasterImportObservationSummary"];

type CsvDiagnosticExample = Pick<
  CsvObservationGroup,
  "code" | "severity" | "row_numbers" | "fields"
> & { count: number };

export function groupCsvExamples(diagnostics: CsvDiagnosticExample[]) {
  const groups = new Map<string, CsvObservationGroup>();
  for (const item of diagnostics) {
    const key = `${item.severity}:${item.code}`;
    const group = groups.get(key) ?? {
      code: item.code,
      severity: item.severity,
      occurrence_count: 0,
      row_numbers: [],
      fields: [],
    };
    group.occurrence_count += item.count;
    group.row_numbers = [
      ...new Set([...group.row_numbers, ...item.row_numbers]),
    ]
      .sort((left, right) => left - right)
      .slice(0, 10);
    group.fields = [...new Set([...group.fields, ...item.fields])].slice(0, 10);
    groups.set(key, group);
  }
  return Array.from(groups.values()).sort(
    (left, right) =>
      Number(left.severity === "warning") -
      Number(right.severity === "warning"),
  );
}

const titles: Record<string, string> = {
  duplicate_key: "Claves duplicadas",
  duplicate_dni: "DNI repetidos",
  duplicate_row: "Filas idénticas",
  period_mismatch: "Periodo incorrecto",
  blank_value: "Campos vacíos",
  required_key_blank: "Campos clave sin completar",
  required_field_blank: "Campos obligatorios sin completar",
};

export function csvObservationTitle(
  group: CsvObservationGroup,
  daily: boolean,
) {
  if (daily && group.code === "period_mismatch") return "Fecha incorrecta";
  return Object.hasOwn(titles, group.code)
    ? titles[group.code]
    : group.severity === "error"
      ? "Error de validación"
      : "Aviso de validación";
}

export function csvObservationGuidance(code: string, daily: boolean) {
  if (daily && code === "period_mismatch") return dailyDateGuidance;
  if (code === "duplicate_key")
    return "Hay registros que comparten la misma combinación de campos clave. Cada clave se cuenta como repetición adicional a partir del segundo registro. Comprueba la clave en el archivo original antes de corregirla.";
  return Object.hasOwn(importGuidance, code)
    ? importGuidance[code as keyof typeof importGuidance]
    : "Revisa los ejemplos y las columnas indicadas en tu archivo.";
}
