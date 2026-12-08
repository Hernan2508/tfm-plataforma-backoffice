// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { MasterComparison } from "./MasterComparison";
import { mastersApi } from "./api";
import { ApiError } from "../../shared/api/accessClient";
import type { components } from "../../contract";
import {
  syntheticDraft,
  syntheticVersion,
  syntheticSource,
  keyId,
  periodId,
} from "./testFixtures";
const periods = {
  results: [
    {
      year: 2026,
      periods: [
        {
          period: "2026-10",
          versions: [syntheticVersion],
          drafts: [{ ...syntheticDraft, validated_revision: 1 }],
          sources: [syntheticSource],
        },
      ],
    },
  ],
};
const response: components["schemas"]["MasterComparisonPage"] = {
  before: {
    type: "version",
    id: syntheticVersion.id,
    revision: null,
    schema_id: "schema-before",
    period: "2026-10",
  },
  after: {
    type: "draft",
    id: syntheticDraft.id,
    revision: 1,
    schema_id: "schema-after",
    period: "2026-10",
  },
  fields: syntheticDraft.schema.fields,
  ignored_field_ids: [periodId],
  summary: { added: 20, modified: 12, removed: 5, unchanged: 20000 },
  count: 37,
  next: "?page=2",
  previous: null,
  results: [
    {
      key_hash: "synthetic-hash",
      key_values: { [keyId]: "Clave sintética 001" },
      before_row_id: "a",
      after_row_id: "b",
      change: "modified",
      changes: [{ field_id: keyId, before: null, after: "" }],
    },
  ],
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
async function open(onReload = vi.fn()) {
  render(
    <MemoryRouter>
      <MasterComparison
        masterId="synthetic-master"
        periods={periods}
        context="synthetic-context"
        onReload={onReload}
      />
    </MemoryRouter>,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Comparar versiones" }),
  );
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Antes" }),
    `version:${syntheticVersion.id}`,
  );
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Después" }),
    `draft:${syntheticDraft.id}`,
  );
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Comparar documentos" })
        .matches(":disabled"),
    ).toBe(false),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Comparar documentos" }),
  );
}
it("compara con revisión vigente, resumen global y null distinto de vacío; pagina y filtra en servidor", async () => {
  const compare = vi
    .spyOn(mastersApi, "comparison")
    .mockResolvedValue(response);
  await open();
  await screen.findByText("Sin valor (null)");
  expect(screen.getByText("Clave sintética 001")).toBeTruthy();
  expect(screen.getByText("Vacío (cadena vacía)")).toBeTruthy();
  expect(screen.getByText("20000")).toBeTruthy();
  expect(compare.mock.calls[0][1]).toEqual({
    before_type: "version",
    before_id: syntheticVersion.id,
    after_type: "draft",
    after_id: syntheticDraft.id,
    after_revision: 1,
    page: 1,
    page_size: 25,
    change: "all",
  });
  expect(compare.mock.calls[0][2]).toBeInstanceOf(AbortSignal);
  await userEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  await waitFor(() => expect(compare.mock.lastCall?.[1].page).toBe(2));
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Tipo de diferencia" }),
    "removed",
  );
  await waitFor(() =>
    expect(compare.mock.lastCall?.[1]).toMatchObject({
      page: 1,
      change: "removed",
    }),
  );
  expect(screen.queryByText("synthetic-hash")).toBeNull();
  expect(
    within(screen.getByRole("combobox", { name: "Antes" })).getAllByRole(
      "option",
    ),
  ).toHaveLength(3);
});
it("409 exige actualizar documentos y nunca conserva diferencias obsoletas", async () => {
  const reload = vi.fn();
  vi.spyOn(mastersApi, "comparison").mockRejectedValue(
    new ApiError(409, "conflict"),
  );
  await open(reload);
  await screen.findByText(/La revisión o estructura cambió/);
  expect(screen.queryByText("Vacío (cadena vacía)")).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Actualizar documentos" }),
  );
  expect(reload).toHaveBeenCalledOnce();
});
it("413 permite reducir página y abrir lecturas sin truncar valores", async () => {
  const compare = vi
    .spyOn(mastersApi, "comparison")
    .mockRejectedValue(new ApiError(413, "too_large"));
  await open();
  await screen.findByText(/No se han truncado valores/);
  expect(
    screen
      .getByRole("link", { name: "Abrir lectura anterior" })
      .getAttribute("href"),
  ).toContain(`/versions/${syntheticVersion.id}/view`);
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Filas por página de comparación" }),
    "1",
  );
  await waitFor(() => expect(compare.mock.lastCall?.[1].page_size).toBe(1));
});
it("cerrar aborta la consulta en vuelo y no hace consultas de filas o fuentes", async () => {
  const compare = vi
    .spyOn(mastersApi, "comparison")
    .mockImplementation(() => new Promise(() => {}));
  const rows = vi.spyOn(mastersApi, "rows");
  await open();
  await waitFor(() => expect(compare).toHaveBeenCalledOnce());
  const signal = compare.mock.calls[0][2]!;
  await userEvent.click(
    screen.getByRole("button", { name: "Cerrar comparación" }),
  );
  expect(signal.aborted).toBe(true);
  expect(rows).not.toHaveBeenCalled();
});
it.each(["source-only", "one-version", "stale-draft", "empty-draft"])(
  "oculta comparar sin dos documentos elegibles: %s",
  (kind) => {
    const period = periods.results[0].periods[0];
    const draft = period.drafts[0];
    render(
      <MemoryRouter>
        <MasterComparison
          masterId="synthetic-master"
          context="synthetic"
          onReload={vi.fn()}
          periods={{
            results: [
              {
                year: 2026,
                periods: [
                  {
                    ...period,
                    versions: kind === "source-only" ? [] : period.versions,
                    drafts:
                      kind === "stale-draft"
                        ? [{ ...draft, validated_revision: null }]
                        : kind === "empty-draft"
                          ? [
                              {
                                ...draft,
                                validation_summary: {
                                  ...draft.validation_summary,
                                  row_count: 0,
                                },
                              },
                            ]
                          : [],
                  },
                ],
              },
            ],
          }}
        />
      </MemoryRouter>,
    );
    expect(
      screen.queryByRole("button", { name: "Comparar versiones" }),
    ).toBeNull();
  },
);
