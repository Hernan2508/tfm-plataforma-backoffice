// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
  act,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route } from "react-router";
import { MasterReadPage } from "./MasterReadPage";
import { api, ApiError } from "../../shared/api/accessClient";
import { MasterVersionsTable } from "./MasterVersionsTable";
import { mastersApi } from "./api";
import { operationJobsApi } from "./operationJobs";
import {
  syntheticMaster,
  syntheticMe,
  syntheticDraft,
  syntheticVersion,
  syntheticSource,
  keyId,
  periodId,
} from "./testFixtures";
import type { PeriodTree } from "./model";
import { currentLimaPeriod, validDailyPeriod } from "./periods";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
function openGroups() {
  document
    .querySelectorAll<HTMLDetailsElement>(
      ".master-year-group, .master-month-group",
    )
    .forEach((group) => {
      if (!group.open) fireEvent.click(group.querySelector("summary")!);
    });
}
function table(
  periods: PeriodTree,
  readOnly = false,
  expand = true,
  master = syntheticMaster,
) {
  const onRevision = vi.fn();
  const onImportSource = vi.fn();
  vi.spyOn(mastersApi, "get").mockResolvedValue(
    readOnly ? { ...master, available_operations: ["masters.read"] } : master,
  );
  vi.spyOn(mastersApi, "periods").mockResolvedValue(periods);
  render(
    <MemoryRouter>
      <Routes>
        <Route
          path="/masters/:masterId/sources/:sourceId/view"
          element={
            <MasterReadPage
              masterId={syntheticMaster.id}
              documentId={syntheticSource.id}
              kind="source"
              me={syntheticMe}
            />
          }
        />
        <Route
          path="*"
          element={
            <MasterVersionsTable
              master={
                readOnly
                  ? {
                      ...master,
                      available_operations: ["masters.read"],
                    }
                  : master
              }
              context="synthetic-context"
              periods={periods}
              onRevision={onRevision}
              onImportSource={onImportSource}
            />
          }
        />
      </Routes>
    </MemoryRouter>,
  );
  if (expand) openGroups();
  return { onRevision, onImportSource };
}

it.each([
  ["matriz_unica", "Matriz Única"],
  ["backs_agrupados", "Backs Agrupados"],
] as const)(
  "muestra la papelera solo en el borrador abierto y confirma su revisión en %s",
  async (kind, name) => {
    const master = { ...syntheticMaster, kind, name, can_discard_draft: true };
    const draft = { ...syntheticDraft, id: `${kind}-draft`, revision: 8 };
    const onRemoved = vi.fn();
    const request = vi.spyOn(api, "request").mockResolvedValue(undefined);
    render(
      <MemoryRouter>
        <MasterVersionsTable
          master={master}
          context={kind}
          periods={{
            results: [
              {
                year: 2026,
                periods: [
                  {
                    period: "2026-10",
                    sources: [syntheticSource],
                    drafts: [draft],
                    versions: [syntheticVersion],
                  },
                ],
              },
            ],
          }}
          onRevision={vi.fn()}
          onImportSource={vi.fn()}
          onRemoved={onRemoved}
        />
      </MemoryRouter>,
    );

    openGroups();
    const table = screen.getByRole("table", {
      name: "Archivos de 2026",
    });
    const draftRow = within(table)
      .getByRole("cell", { name: `${name} · Borrador · revisión 8` })
      .closest("tr")!;
    const buttons = within(table).getAllByRole("button", {
      name: "Descartar borrador",
    });
    expect(buttons).toEqual([
      within(draftRow).getByRole("button", { name: "Descartar borrador" }),
    ]);
    await userEvent.click(buttons[0]);

    const dialog = screen.getByRole("dialog", { name: "Descartar borrador" });
    const input = within(dialog).getByRole("textbox", { name: /DESCARTAR/ });
    const confirm = within(dialog).getByRole<HTMLButtonElement>("button", {
      name: "Descartar borrador",
    });
    await userEvent.type(input, "descartar");
    expect(confirm.disabled).toBe(true);
    expect(request).not.toHaveBeenCalled();

    await userEvent.clear(input);
    await userEvent.type(input, "DESCARTAR");
    await userEvent.click(confirm);

    expect(request).toHaveBeenCalledExactlyOnceWith(
      `/masters/${master.id}/drafts/${draft.id}/discard`,
      "POST",
      { confirmation: "DESCARTAR", expected_revision: 8 },
    );
    expect(onRemoved).toHaveBeenCalledExactlyOnceWith("Borrador descartado.");
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);

it.each([
  ["matriz_unica", "source", "Eliminar archivo", syntheticSource.id, "Archivo"],
  [
    "backs_agrupados",
    "version",
    "Eliminar versión",
    syntheticVersion.id,
    "Versión",
  ],
] as const)(
  "aplica permisos y confirma el retiro de %s para la fila %s",
  async (kind, entryKind, label, entryId, subject) => {
    const archiveSource = entryKind === "source";
    const master = {
      ...syntheticMaster,
      kind,
      revision: 16,
      can_archive_source: archiveSource,
      can_archive_version: !archiveSource,
    };
    const onRemoved = vi.fn();
    const request = vi.spyOn(api, "request").mockResolvedValue(undefined);
    render(
      <MemoryRouter>
        <MasterVersionsTable
          master={master}
          context={kind}
          periods={{
            results: [
              {
                year: 2026,
                periods: [
                  {
                    period: "2026-09",
                    sources: [syntheticSource],
                    drafts: [syntheticDraft],
                    versions: [syntheticVersion],
                  },
                ],
              },
            ],
          }}
          onRevision={vi.fn()}
          onImportSource={vi.fn()}
          onRemoved={onRemoved}
        />
      </MemoryRouter>,
    );
    openGroups();
    const table = within(
      screen.getByRole("table", { name: "Archivos de 2026" }),
    );
    expect(
      table.queryByRole("button", {
        name: archiveSource ? "Eliminar versión" : "Eliminar archivo",
      }),
    ).toBeNull();
    expect(
      table.queryByRole("button", { name: "Descartar borrador" }),
    ).toBeNull();
    const states = within(table.getByRole("columnheader", { name: "Estado" }));
    await userEvent.click(
      states.getByRole("button", { name: "Ayuda de estados" }),
    );
    expect(
      within(
        screen.getByRole("dialog", { name: "Ayuda de estados" }),
      ).getByText("Versión publicada para consulta de solo lectura."),
    ).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    const actions = within(
      table.getByRole("columnheader", { name: "Acciones" }),
    );
    await userEvent.click(
      actions.getByRole("button", { name: "Ayuda de acciones" }),
    );
    const help = within(
      screen.getByRole("dialog", { name: "Ayuda de acciones" }),
    );
    expect(help.getByText(label)).toBeTruthy();
    expect(
      help.queryByText(archiveSource ? "Eliminar versión" : "Eliminar archivo"),
    ).toBeNull();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(table.getByRole("button", { name: label }));

    const dialog = within(screen.getByRole("dialog", { name: label }));
    expect(dialog.getByText("Septiembre 2026")).toBeTruthy();
    const confirm = dialog.getByRole<HTMLButtonElement>("button", {
      name: label,
    });
    await userEvent.type(
      dialog.getByRole("textbox", { name: /ELIMINAR/ }),
      "ELIMINAR",
    );
    const reason = dialog.getByRole("textbox", {
      name: "Motivo de eliminación",
    });
    await userEvent.type(reason, "Error");
    expect(confirm.disabled).toBe(true);
    expect(request).not.toHaveBeenCalled();

    await userEvent.clear(reason);
    await userEvent.type(reason, "  Archivo cargado por error  ");
    await userEvent.click(confirm);
    expect(request).toHaveBeenCalledExactlyOnceWith(
      `/masters/${master.id}/${entryKind}s/${entryId}/archive`,
      "POST",
      {
        confirmation: "ELIMINAR",
        expected_revision: 16,
        reason: "Archivo cargado por error",
      },
    );
    expect(onRemoved).toHaveBeenCalledExactlyOnceWith(
      `${subject} retirad${archiveSource ? "o" : "a"} del listado activo.`,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);

it("no recupera como fila activa el borrador de una versión retirada", () => {
  table({
    results: [
      {
        year: 2026,
        periods: [
          {
            period: "2026-10",
            sources: [],
            drafts: [{ ...syntheticDraft, status: "published" }],
            versions: [],
          },
        ],
      },
    ],
  });
  expect(screen.queryByRole("cell", { name: "Publicado" })).toBeNull();
  expect(
    screen.getByText(
      "No hay fuentes, borradores ni publicaciones registradas.",
    ),
  ).toBeTruthy();
});

it.each(["matriz_unica", "backs_agrupados"] as const)(
  "%s agrupa sólo por año, inicialmente contraído, con todos los meses en la misma tabla",
  async (kind) => {
    table(
      {
        results: [
          {
            year: 2025,
            periods: [
              {
                period: "2025-12",
                sources: [],
                drafts: [{ ...syntheticDraft, id: "older", period: "2025-12" }],
                versions: [],
              },
            ],
          },
          {
            year: 2026,
            periods: [
              {
                period: "2026-09",
                sources: [],
                drafts: [{ ...syntheticDraft, id: "old", period: "2026-09" }],
                versions: [],
              },
              {
                period: "2026-10",
                sources: [],
                drafts: [syntheticDraft],
                versions: [],
              },
            ],
          },
        ],
      },
      false,
      false,
      { ...syntheticMaster, kind },
    );
    expect(screen.queryByLabelText("Mes")).toBeNull();
    expect(screen.queryByLabelText("Año")).toBeNull();
    const years =
      document.querySelectorAll<HTMLDetailsElement>(".master-year-group");
    expect([...years].every((group) => !group.open)).toBe(true);
    expect(years[0].querySelector("summary")?.textContent).toContain("2026");
    expect(years[1].querySelector("summary")?.textContent).toContain("2025");
    await userEvent.click(screen.getByLabelText("2026 · 2 archivos"));
    expect(document.querySelector(".master-month-group")).toBeNull();
    const currentRows = within(
      screen.getByRole("table", { name: "Archivos de 2026" }),
    ).getAllByRole("row");
    expect(
      within(currentRows[1]).getByRole("cell", { name: "Octubre 2026" }),
    ).toBeTruthy();
    expect(
      within(currentRows[2]).getByRole("cell", { name: "Septiembre 2026" }),
    ).toBeTruthy();
    expect(years[1].open).toBe(false);
    await userEvent.click(screen.getByLabelText("2025 · 1 archivo"));
    expect(screen.getByRole("cell", { name: "Diciembre 2025" })).toBeTruthy();
  },
);
it("distingue validación vigente de borrador, permite editar validado y no duplica el borrador publicado", () => {
  table({
    results: [
      {
        year: 2026,
        periods: [
          {
            period: "2026-10",
            sources: [syntheticSource],
            drafts: [
              {
                ...syntheticDraft,
                id: "validated",
                validated_revision: syntheticDraft.revision,
              },
              { ...syntheticDraft, id: "stale", validated_revision: 0 },
              {
                ...syntheticDraft,
                id: syntheticVersion.source_draft_id,
                status: "published",
              },
            ],
            versions: [syntheticVersion],
          },
        ],
      },
    ],
  });
  const validRow = screen
    .getByRole("cell", { name: "Validado" })
    .closest("tr")!;
  expect(within(validRow).getByRole("link", { name: "Editar" })).toBeTruthy();
  expect(within(validRow).getByRole("link", { name: "Importar" })).toBeTruthy();
  expect(screen.getAllByRole("cell", { name: "Publicado" })).toHaveLength(1);
  expect(screen.getAllByRole("cell", { name: "Borrador" })).toHaveLength(1);
  const sourceRow = screen
    .getByRole("cell", { name: syntheticSource.name })
    .closest("tr")!;
  expect(sourceRow.textContent).toContain("Registrado por: No registrado");
  expect(
    within(sourceRow).getByRole("button", { name: "Editar" }),
  ).toBeTruthy();
  expect(
    within(sourceRow).queryByRole("button", { name: "Importar" }),
  ).toBeNull();
  const published = screen
    .getByRole("cell", { name: "Publicado" })
    .closest("tr")!;
  expect(published.textContent).toContain(
    `Publicado por: ${syntheticVersion.published_by.display_name}`,
  );
  expect(within(published).queryByRole("link", { name: "Editar" })).toBeNull();
});
it("Ver fuente consulta originales paginados sin crear borrador y mantiene grid durante la espera", async () => {
  const first: Awaited<ReturnType<typeof mastersApi.querySourceRows>> = {
    source_id: syntheticSource.id,
    schema: syntheticDraft.schema,
    context: {
      kind: "source",
      id: syntheticSource.id,
      schema_id: syntheticDraft.schema.id,
      revision: null,
    },
    total_count: 51,
    count: 51,
    page: 1,
    page_size: 50,
    next_page: 2,
    previous_page: null,
    results: [
      {
        id: "row-original",
        source_row_number: 2,
        values: { [keyId]: "ORIGINAL", [periodId]: "202609" },
      },
    ],
  };
  let resolve!: (value: typeof first) => void;
  const rows = vi
    .spyOn(mastersApi, "querySourceRows")
    .mockResolvedValueOnce(first)
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
  const create = vi.spyOn(mastersApi, "createDraft");
  const importFile = vi.spyOn(mastersApi, "createImport");
  table(
    {
      results: [
        {
          year: 2026,
          periods: [
            {
              period: "2026-10",
              sources: [syntheticSource],
              drafts: [],
              versions: [],
            },
          ],
        },
      ],
    },
    true,
  );
  const trigger = screen.getByRole("link", { name: "Ver" });
  await userEvent.click(trigger);
  const grid = await screen.findByRole("grid");
  const modal = document.querySelector<HTMLElement>(".master-read-document")!;
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    within(grid).getByRole("button", { name: "Periodo, fila 1: 202609" }),
  ).toBeTruthy();
  expect(within(modal).getByText(/Valores originales/)).toBeTruthy();
  expect(within(modal).queryByRole("link", { name: /editor/ })).toBeNull();
  await userEvent.click(
    within(modal).getByRole("button", { name: "Siguiente" }),
  );
  expect(within(modal).getByRole("grid")).toBe(grid);
  expect(
    within(modal).getByText(/Se muestran las filas de la página 1/),
  ).toBeTruthy();
  await act(async () =>
    resolve({
      ...first,
      page: 2,
      previous_page: 1,
      next_page: null,
      results: [],
    }),
  );
  await waitFor(() => expect(rows).toHaveBeenCalledTimes(2));
  expect(rows.mock.calls[1].slice(0, 2)).toEqual([
    syntheticMaster.id,
    syntheticSource.id,
  ]);
  expect(rows.mock.calls[1][2]).toMatchObject({ page: 2 });
  expect(create).not.toHaveBeenCalled();
  expect(importFile).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("link", { name: "Volver a la maestra" }),
  );
  expect(screen.queryByRole("grid")).toBeNull();
  openGroups();
  expect(screen.getByRole("link", { name: "Ver" })).toBeTruthy();
});
it.each([403, 404])(
  "una denegación %s al paginar retira las filas retenidas",
  async (status) => {
    vi.spyOn(mastersApi, "querySourceRows")
      .mockResolvedValueOnce({
        source_id: syntheticSource.id,
        schema: syntheticDraft.schema,
        context: {
          kind: "source",
          id: syntheticSource.id,
          schema_id: syntheticDraft.schema.id,
          revision: null,
        },
        total_count: 51,
        count: 51,
        page: 1,
        page_size: 50,
        next_page: 2,
        previous_page: null,
        results: [
          { id: "row", source_row_number: 2, values: { [keyId]: "ORIGINAL" } },
        ],
      })
      .mockRejectedValueOnce(new ApiError(status, "forbidden"));
    table(
      {
        results: [
          {
            year: 2026,
            periods: [
              {
                period: "2026-10",
                sources: [syntheticSource],
                drafts: [],
                versions: [],
              },
            ],
          },
        ],
      },
      true,
    );
    await userEvent.click(screen.getByRole("link", { name: "Ver" }));
    await screen.findByRole("grid");
    const modal = document.querySelector<HTMLElement>(".master-read-document")!;
    await userEvent.click(
      within(modal).getByRole("button", { name: "Siguiente" }),
    );
    await within(modal).findByRole("alert");
    expect(within(modal).queryByRole("grid")).toBeNull();
    expect(within(modal).queryByText("ORIGINAL")).toBeNull();
  },
);
it("el periodo inicial usa Lima incluso en el límite de mes UTC", () => {
  const now = new Date("2026-11-01T02:00:00Z");
  expect(currentLimaPeriod("month", now)).toBe("2026-10");
  expect(currentLimaPeriod("day", now)).toBe("2026-10-31");
  expect(validDailyPeriod("2026-02-29")).toBe(false);
  expect(validDailyPeriod("2024-02-29")).toBe(true);
});
it("Maestra Personal conserva año y mes contraídos y días exactos descendentes", async () => {
  render(
    <MemoryRouter>
      <MasterVersionsTable
        master={{
          ...syntheticMaster,
          kind: "personal",
          period_granularity: "day",
        }}
        context="personal"
        periods={{
          results: [
            {
              year: 2026,
              periods: ["2026-04-28", "2026-04-29", "2026-03-31"].map(
                (period) => ({
                  period,
                  sources: [
                    {
                      ...syntheticSource,
                      id: period,
                      period,
                      name: `Maestra_Personal_${period.replaceAll("-", "")}_replica.csv`,
                    },
                  ],
                  drafts: [],
                  versions: [],
                }),
              ),
            },
          ],
        }}
        onRevision={vi.fn()}
        onImportSource={vi.fn()}
      />
    </MemoryRouter>,
  );
  const year =
    document.querySelector<HTMLDetailsElement>(".master-year-group")!;
  const months = [
    ...year.querySelectorAll<HTMLDetailsElement>(".master-month-group"),
  ];
  expect(year.open).toBe(false);
  expect(months).toHaveLength(2);
  expect(months.every((month) => !month.open)).toBe(true);
  await userEvent.click(screen.getByLabelText("2026 · 3 archivos"));
  expect(months.every((month) => !month.open)).toBe(true);
  await userEvent.click(screen.getByLabelText("Abril 2026 · 2 archivos"));
  expect(months[0].open).toBe(true);
  expect(months[1].open).toBe(false);
  const april = within(
    screen.getByRole("table", { name: "Archivos de Abril 2026" }),
  );
  expect(
    april.getByRole("columnheader", { name: "Fecha del archivo" }),
  ).toBeTruthy();
  expect(april.getByRole("columnheader", { name: "Registro" })).toBeTruthy();
  expect(april.getByText("Maestra_Personal_20260429.csv")).toBeTruthy();
  expect(april.queryByText(/_replica/)).toBeNull();
  const rows = april.getAllByRole("row");
  expect(rows).toHaveLength(3);
  expect(
    within(rows[1]).getByRole("cell", { name: "29/04/2026" }),
  ).toBeTruthy();
  expect(
    within(rows[2]).getByRole("cell", { name: "28/04/2026" }),
  ).toBeTruthy();
});
it("Nueva revisión pide preparar un borrador y no modifica la publicación desde la tabla", async () => {
  const create = vi.spyOn(mastersApi, "createDraft");
  const { onRevision } = table({
    results: [
      {
        year: 2026,
        periods: [
          {
            period: "2026-10",
            sources: [],
            drafts: [],
            versions: [syntheticVersion],
          },
        ],
      },
    ],
  });
  await userEvent.click(screen.getByRole("button", { name: "Editar" }));
  expect(onRevision).toHaveBeenCalledWith(
    expect.objectContaining({
      id: syntheticVersion.id,
      period: syntheticVersion.period,
    }),
  );
  expect(create).not.toHaveBeenCalled();
});
it("la consulta de fuente usa solo paginación y exporta por el endpoint autorizado", async () => {
  const request = vi.spyOn(api, "request").mockResolvedValue({});
  const download = vi.spyOn(api, "download").mockResolvedValue(new Blob());
  await mastersApi.sourceRows("master", "source", 2);
  const url = new URL(request.mock.calls[0][0], "http://tfm.test");
  expect(url.pathname).toBe("/masters/master/sources/source/rows");
  expect([...url.searchParams.entries()]).toEqual([
    ["page", "2"],
    ["page_size", "50"],
  ]);
  vi.spyOn(operationJobsApi, "create").mockResolvedValue({
    job: {
      id: "job-source",
      kind: "export",
      status: "succeeded",
      progress: { phase: "done", completed: 1, total: 1 },
      created_at: "",
      updated_at: "",
      cancel_requested: false,
      error: null,
      result: {
        download_url: "/api/v1/jobs/job-source/download",
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      },
    },
  });
  await mastersApi.exportSource("master", "source");
  expect(download).toHaveBeenCalledWith(
    "/jobs/job-source/download",
    expect.any(AbortSignal),
    undefined,
  );
});
