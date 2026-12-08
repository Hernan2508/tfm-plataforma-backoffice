import { expect, type Page } from "@playwright/test";

// Prueba semántica acotada con la fuente propia de 55 filas: filtros antes de paginar.
export async function checkSourceColumnFilters(
  page: Page,
  masterId: string,
  sourceId: string,
) {
  const base = `/api/v1/masters/${masterId}/sources/${sourceId}/rows`;
  const read = async (pageNumber: number, filters?: Record<string, string>) => {
    const response = await page.request.get(
      `${base}?${new URLSearchParams({ page: String(pageNumber), page_size: "4", ...(filters ? { column_filters: JSON.stringify(filters) } : {}) })}`,
    );
    expect(response.status()).toBe(200);
    return response.json();
  };
  const first = await read(1);
  expect(first.count).toBe(55);
  expect(first.results).toHaveLength(4);
  const key = first.schema.fields.find(
    (field: { source_name: string }) => field.source_name === "Back_Office_BA",
  ).id;
  const note = first.schema.fields.find(
    (field: { source_name: string }) => field.source_name === "Nota_QA",
  ).id;
  const filters = { [key]: "paginada 05", [note]: "consulta" };
  const matched = await read(1, filters);
  expect(matched.count).toBe(5);
  expect(matched.results).toHaveLength(4);
  expect(
    matched.results.every(
      (row: { values: Record<string, string> }) =>
        row.values[key].includes("paginada 05") &&
        row.values[note].includes("consulta"),
    ),
  ).toBe(true);
  expect(
    matched.results.every(
      (row: { id: string }) =>
        !first.results.some(
          (baseline: { id: string }) => baseline.id === row.id,
        ),
    ),
  ).toBe(true);
  const last = await read(2, filters);
  expect(last.count).toBe(5);
  expect(last.results).toHaveLength(1);
  const unfilteredLast = await read(14);
  expect(last.results[0].id).toBe(unfilteredLast.results.at(-1).id);
  expect(last.results[0].source_row_number).toBe(56);
  expect(
    (await read(1, { [key]: "paginada 05", [note]: "QA inexistente" })).count,
  ).toBe(0);
}

export async function checkMasterActivity(
  page: Page,
  masterId: string,
  allowed: boolean,
) {
  const detail = await page.request.get(`/api/v1/masters/${masterId}`);
  expect(detail.status()).toBe(200);
  expect((await detail.json()).can_view_activity).toBe(allowed);
  expect(
    (
      await page.request.get(
        `/api/v1/masters/${masterId}/events?page=1&page_size=4`,
      )
    ).status(),
  ).toBe(allowed ? 200 : 404);
}
