import type { components } from "../../contract";
export type MasterDetail = components["schemas"]["MasterDetail"];
export type Draft = components["schemas"]["MasterDraftDetail"];
export type Version = components["schemas"]["MasterVersionDetail"];
export type ImportPreview = components["schemas"]["MasterImport"];
export type Source = components["schemas"]["MasterSource"];
export type Schema = components["schemas"]["MasterSchemaSnapshot"];
export type Diagnostic = components["schemas"]["MasterDiagnostic"];
export type PeriodTree = components["schemas"]["MasterPeriodsTree"];
export type SourceTree = components["schemas"]["MasterSourcesTree"];
export type Responsibility = components["schemas"]["MasterResponsibility"];
export type Responsibilities = components["schemas"]["MasterResponsibilities"];
export type ResponsibilityAssignment =
  components["schemas"]["MasterResponsibilityAssignment"];
export function hasOperation(
  master: { available_operations?: string[] },
  operation: string,
) {
  return master.available_operations?.includes(`masters.${operation}`) ?? false;
}
