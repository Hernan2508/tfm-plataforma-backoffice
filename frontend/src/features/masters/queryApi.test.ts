import { afterEach, expect, it, vi } from "vitest";
import { api } from "../../shared/api/accessClient";
import { mastersApi } from "./api";
afterEach(() => vi.restoreAllMocks());
it("envía las ocho lecturas nuevas por POST con su cuerpo y señal, sin filtros en URL", async () => {
  const request = vi.spyOn(api, "request").mockResolvedValue({});
  const signal = new AbortController().signal;
  const rows = { page: 1, page_size: 50 };
  const mutable = { ...rows, expected_revision: 7 };
  const facet = {
    field_id: "field",
    value_search: " ",
    direction: "asc" as const,
    nulls: "first" as const,
  };
  const mutableFacet = { ...facet, expected_revision: 7 };
  await mastersApi.queryDraftRows("m", "d", mutable, signal);
  await mastersApi.queryVersionRows("m", "v", rows, signal);
  await mastersApi.queryImportRows(
    "m",
    "d",
    "i",
    { ...mutable, issue: "all" },
    signal,
  );
  await mastersApi.querySourceRows("m", "s", rows, signal);
  await mastersApi.draftColumnValues("m", "d", mutableFacet, signal);
  await mastersApi.versionColumnValues("m", "v", facet, signal);
  await mastersApi.importColumnValues(
    "m",
    "d",
    "i",
    { ...mutableFacet, issue: "all" },
    signal,
  );
  await mastersApi.sourceColumnValues("m", "s", facet, signal);
  expect(request.mock.calls.map((call) => [call[0], call[1], call[3]])).toEqual(
    [
      ["/masters/m/drafts/d/rows/query", "POST", signal],
      ["/masters/m/versions/v/rows/query", "POST", signal],
      ["/masters/m/drafts/d/imports/i/rows/query", "POST", signal],
      ["/masters/m/sources/s/rows/query", "POST", signal],
      ["/masters/m/drafts/d/column-values", "POST", signal],
      ["/masters/m/versions/v/column-values", "POST", signal],
      ["/masters/m/drafts/d/imports/i/column-values", "POST", signal],
      ["/masters/m/sources/s/column-values", "POST", signal],
    ],
  );
  expect(request.mock.calls[0][2]).toEqual(mutable);
  expect(request.mock.calls[6][2]).toEqual({ ...mutableFacet, issue: "all" });
});
it("rechaza una consulta excesiva antes de llegar al cliente HTTP", async () => {
  const request = vi.spyOn(api, "request");
  await expect(
    mastersApi.queryVersionRows("m", "v", {
      page: 1,
      page_size: 50,
      column_filters: { field: "á".repeat(5000) },
    }),
  ).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
