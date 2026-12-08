import { importGuidance } from "./importGuidance";

const labels: Record<string, string> = {
  duplicate_key: "Clave duplicada",
  duplicate_dni: "DNI repetido",
  duplicate_row: "Fila idéntica",
  empty_key: "Clave vacía",
  empty_value: "Valor vacío",
  blank_value: "Valor vacío",
  period_mismatch: "Periodo diferente al seleccionado",
  invalid_period: "Periodo inválido",
  missing_column: "Falta una columna",
  unknown_column: "Columna no reconocida",
  required_field: "Campo obligatorio",
  required_key_blank: "Campo clave obligatorio",
  required_field_blank: "Campo obligatorio sin completar",
};
export const diagnosticText = (code: string) => labels[code] ?? code;
const suggestions: Record<string, string> = {
  duplicate_key:
    "Localiza las filas con la misma clave y corrige la duplicidad antes de revalidar.",
  duplicate_dni: importGuidance.duplicate_dni,
  duplicate_row: importGuidance.duplicate_row,
  empty_key: "Completa los campos clave de las filas indicadas y revalida.",
  empty_value:
    "Revisa si el dato informativo corresponde; un vacío informativo no siempre bloquea.",
  blank_value:
    "Revisa si el dato informativo corresponde; un vacío informativo no siempre bloquea.",
  period_mismatch:
    "Comprueba que el periodo del archivo coincida con el borrador; no cambies la columna protegida en la hoja.",
  invalid_period:
    "Revisa el periodo de origen y prepara un archivo correspondiente al periodo seleccionado.",
  missing_column:
    "Compara las cabeceras con la plantilla del borrador y añade la columna que falta.",
  unknown_column:
    "Compara las cabeceras con el diccionario; corrige el nombre o revisa la estructura autorizada.",
  required_field:
    "Completa el campo indicado según la definición registrada y revalida.",
  required_key_blank: importGuidance.required_key_blank,
  required_field_blank: importGuidance.required_field_blank,
};
export const diagnosticSuggestion = (code: string) =>
  suggestions[code] ??
  "Revisa las referencias y la definición del campo. Corrige el origen o la hoja y vuelve a validar.";
