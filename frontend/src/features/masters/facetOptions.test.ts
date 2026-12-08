import { expect, it, vi } from "vitest";
import { createMasterFacets } from "./facetOptions";
import { validateMasterQuery } from "./queryLimits";
it("valida el reemplazo y el orden como un plan antes de aplicar estados", () => {
  const field = "f".repeat(36);
  const legacy = Object.fromEntries(
    Array.from({ length: 20 }, (_, i) => [
      i === 0 ? field : String(i).padStart(36, "0"),
      "🙂".repeat(90),
    ]),
  );
  const body = () => ({
    page: 1,
    page_size: 50,
    column_filters: legacy,
    column_filters_v2: { version: 2, columns: {} },
    expected_revision: 1,
  });
  while (new TextEncoder().encode(JSON.stringify(body())).byteLength > 8180)
    legacy[field] = Array.from(legacy[field]).slice(0, -1).join("");
  validateMasterQuery(body());
  const sort = {
    field_id: field,
    direction: "asc" as const,
    nulls: "first" as const,
  };
  // A near-limit legacy query can be replaced by a much smaller selection.
  const onApply = vi.fn();
  const onSort = vi.fn();
  const facets = createMasterFacets({
    target: {
      masterId: "master",
      id: "draft",
      kind: "draft",
      revision: 1,
      schemaId: "schema",
    },
    contextKey: "context",
    legacy,
    filters: {},
    onApply,
    onSort,
  });
  expect(() => facets.onSort(sort)).toThrow();
  expect(onSort).not.toHaveBeenCalled();
  facets.commit(field, undefined, sort);
  expect(onApply).toHaveBeenCalledTimes(1);
  expect(onApply.mock.calls[0][0][field]).toBeUndefined();
  expect(onSort).toHaveBeenCalledWith(sort);
  onApply.mockClear();
  onSort.mockClear();
  expect(() => facets.restore({ huge: "x".repeat(9000) }, {}, sort)).toThrow();
  expect(onApply).not.toHaveBeenCalled();
  expect(onSort).not.toHaveBeenCalled();
});
it("limita el tamaño real UTF8 y la suma de selectores antes de consultar", () => {
  expect(() => validateMasterQuery({ q: "🙂".repeat(151) })).toThrow();
  expect(() =>
    validateMasterQuery({
      column_filters_v2: {
        version: 2,
        columns: {
          field: {
            mode: "values",
            keys: Array.from({ length: 201 }, (_, index) =>
              index.toString(16).padStart(64, "0"),
            ),
          },
        },
      },
    }),
  ).toThrow();
  expect(() =>
    validateMasterQuery({ column_filters: { field: "á".repeat(4100) } }),
  ).toThrow();
});
