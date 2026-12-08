import type { Page } from "../../shared/api/accessClient";
import {
  protectedField,
  type GridChanges,
  type GridField,
  type GridRow,
} from "./gridTypes";
export function projectSavedBatch<T extends Page<GridRow>>(
  page: T,
  changes: GridChanges,
  fields: GridField[],
  period: string,
): T {
  const normalized = (values: GridRow["values"]) => ({
    ...values,
    ...Object.fromEntries(
      fields
        .filter((field) => !field.retired && protectedField(field))
        .map((field) => [field.id, period.replace(/-/g, "")]),
    ),
  });
  return {
    ...page,
    count: page.count + changes.creates.length,
    results: [
      ...page.results.map((row) => {
        const update = changes.updates.find((change) => change.id === row.id);
        return update
          ? {
              ...row,
              values: normalized({ ...row.values, ...update.values }),
              diagnostics: undefined,
            }
          : row;
      }),
      ...changes.creates.map((row) => ({
        id: row.id,
        values: normalized(row.values),
        source_row_number: null,
      })),
    ],
  };
}
