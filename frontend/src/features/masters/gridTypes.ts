export type GridField = {
  id: string;
  label: string;
  source_name: string;
  is_key: boolean;
  is_period?: boolean;
  retired: boolean;
  description?: string | null;
  format_hint?: string | null;
  example?: string | null;
};
export type GridDiagnostic = {
  code: string;
  severity: "error" | "warning";
  row_ids: string[];
  field_ids: string[];
  count: number;
};
export type GridRow = {
  id: string;
  values: Record<string, string | null>;
  diagnostics?: GridDiagnostic[];
  source_row_number?: number | null;
};
// Local editing buffer, independent of the HTTP batch contract.
export type GridChanges = {
  updates: { id: string; values: Record<string, string | null> }[];
  creates: { id: string; values: Record<string, string | null> }[];
};
export function protectedField(field: GridField) {
  return (
    field.is_period ??
    field.source_name.trim().toLocaleLowerCase() === "periodo"
  );
}
