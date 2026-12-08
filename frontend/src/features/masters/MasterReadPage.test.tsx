// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, createMemoryRouter, RouterProvider } from "react-router";
import { api, ApiError } from "../../shared/api/accessClient";
import { MasterReadPage } from "./MasterReadPage";
import { MasterEditorPage } from "./MasterEditorPage";
import { mastersApi } from "./api";
import * as download from "./download";
import {
  syntheticMaster,
  syntheticDraft,
  syntheticVersion,
  syntheticMe,
  syntheticSource,
  syntheticImport,
  keyId,
  textId,
} from "./testFixtures";
beforeEach(() => {
  for (const method of [
    "draftColumnValues",
    "versionColumnValues",
    "importColumnValues",
    "sourceColumnValues",
  ] as const) {
    vi.spyOn(mastersApi, method).mockImplementation(
      async (
        _master: string,
        ...args: unknown[]
      ): Promise<Awaited<ReturnType<typeof mastersApi.draftColumnValues>>> => {
        const body = args.find(
          (arg) => typeof arg === "object" && arg !== null && "field_id" in arg,
        ) as { field_id: string };
        return {
          context: {
            kind:
              method === "versionColumnValues"
                ? "version"
                : method === "sourceColumnValues"
                  ? "source"
                  : method === "importColumnValues"
                    ? "import"
                    : "draft",
            id:
              method === "versionColumnValues"
                ? syntheticVersion.id
                : method === "sourceColumnValues"
                  ? syntheticSource.id
                  : method === "importColumnValues"
                    ? syntheticImport.id
                    : syntheticDraft.id,
            schema_id: syntheticDraft.schema.id,
            revision:
              method === "versionColumnValues" ||
              method === "sourceColumnValues"
                ? null
                : 1,
          },
          field_id: body.field_id,
          matched_row_count: 1,
          distinct_count: 1,
          values: [{ key: "a".repeat(64), value: "Texto", count: 1 }],
          next_cursor: null,
        };
      },
    );
  }
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it.each(
  [400, 503].flatMap((status) =>
    [false, true].map((editing) => ({ status, editing })),
  ),
)(
  "error $status permite limpiar filtro y recuperar filas; editor=$editing",
  async ({ status, editing }) => {
    vi.spyOn(mastersApi, "get").mockResolvedValue(syntheticMaster);
    vi.spyOn(mastersApi, "draft").mockResolvedValue(syntheticDraft);
    vi.spyOn(mastersApi, "version").mockResolvedValue(syntheticVersion);
    vi.spyOn(mastersApi, "periods").mockResolvedValue({
      results: [
        {
          year: 2026,
          periods: [
            {
              period: "2026-10",
              drafts: [],
              sources: [],
              versions: [syntheticVersion],
            },
          ],
        },
      ],
    });
    const data = {
      context: {
        kind: "draft" as const,
        id: syntheticDraft.id,
        schema_id: syntheticDraft.schema.id,
        revision: 1,
      },
      total_count: 1,
      count: 1,
      page: 1,
      page_size: 50,
      next_page: null,
      previous_page: null,
      results: [{ id: "row", values: { [keyId]: "001" } }],
    };
    const rows = editing
      ? vi.spyOn(mastersApi, "queryDraftRows")
      : vi.spyOn(mastersApi, "queryVersionRows");
    rows
      .mockResolvedValueOnce(data)
      .mockRejectedValueOnce(new ApiError(status, "validation_error"))
      .mockResolvedValueOnce(data);
    if (editing)
      render(
        <RouterProvider
          router={createMemoryRouter([
            {
              path: "/",
              element: (
                <MasterEditorPage
                  masterId={syntheticMaster.id}
                  documentId={syntheticDraft.id}
                  mode="draft"
                  me={syntheticMe}
                />
              ),
            },
          ])}
        />,
      );
    else
      render(
        <MemoryRouter>
          <MasterReadPage
            masterId={syntheticMaster.id}
            documentId={syntheticVersion.id}
            kind="version"
            me={syntheticMe}
          />
        </MemoryRouter>,
      );
    await screen.findByRole("grid");
    await userEvent.click(
      screen.getByRole("button", { name: /^Filtrar columna Código/ }),
    );
    await userEvent.type(screen.getByLabelText("Buscar valores"), "fallo");
    await userEvent.click(
      screen.getByRole("button", { name: "Seleccionar búsqueda completa" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Aplicar" }).matches(":disabled"),
      ).toBe(false),
    );
    await userEvent.click(screen.getByRole("button", { name: "Aplicar" }));
    const trigger = screen.getByRole("button", {
      name: /^Filtrar columna Código/,
    });
    await waitFor(() => expect(trigger.matches(":disabled")).toBe(false));
    const clear = screen.getByRole("button", { name: "Quitar filtro Código" });
    expect(rows).toHaveBeenCalledTimes(2);
    expect(
      screen
        .getByRole("button", { name: "Código, fila 1: 001" })
        .matches(":disabled"),
    ).toBe(true);
    await userEvent.click(clear);
    await waitFor(() => expect(rows).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Código, fila 1: 001" })
          .matches(":disabled"),
      ).toBe(false),
    );
    expect(rows.mock.calls[2][2]).toMatchObject({
      column_filters: {},
      column_filters_v2: { version: 2, columns: {} },
    });
  },
);
it.each(["draft", "version"] as const)(
  "consulta %s en página propia sin controles de escritura aunque el actor pueda editar",
  async (kind) => {
    vi.spyOn(mastersApi, "get").mockResolvedValue(syntheticMaster);
    vi.spyOn(mastersApi, "periods").mockResolvedValue({
      results: [
        {
          year: 2026,
          periods: [
            {
              period: "2026-10",
              drafts: kind === "draft" ? [syntheticDraft] : [],
              versions: kind === "version" ? [syntheticVersion] : [],
              sources: [],
            },
          ],
        },
      ],
    });
    vi.spyOn(mastersApi, "draft").mockResolvedValue(syntheticDraft);
    vi.spyOn(mastersApi, "version").mockResolvedValue(syntheticVersion);
    const data = {
      context: {
        kind: "draft" as const,
        id: syntheticDraft.id,
        schema_id: syntheticDraft.schema.id,
        revision: 1,
      },
      total_count: 1,
      count: 1,
      page: 1,
      page_size: 50,
      next_page: null,
      previous_page: null,
      results: [
        { id: "row", values: { [keyId]: "001", [textId]: "Histórico" } },
      ],
    };
    vi.spyOn(mastersApi, "queryDraftRows").mockResolvedValue(data);
    vi.spyOn(mastersApi, "queryVersionRows").mockResolvedValue(data);
    const batch = vi.spyOn(mastersApi, "batchDraft");
    render(
      <MemoryRouter>
        <MasterReadPage
          masterId={syntheticMaster.id}
          documentId={
            kind === "draft" ? syntheticDraft.id : syntheticVersion.id
          }
          kind={kind}
          me={syntheticMe}
        />
      </MemoryRouter>,
    );
    await screen.findByRole("grid");
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.dblClick(
      screen.getByRole("button", { name: "Código, fila 1: 001" }),
    );
    expect(
      screen.queryByRole("textbox", { name: "Valor de Código" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Guardar cambios" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Agregar fila" })).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Volver a la maestra" })
        .getAttribute("href"),
    ).toBe(`/masters/${syntheticMaster.id}`);
    expect(batch).not.toHaveBeenCalled();
  },
);
it("barra inicial reúne tres iconos y abre una sola carga explícita; no actualiza lectura rutinariamente", async () => {
  vi.spyOn(mastersApi, "get").mockResolvedValue(syntheticMaster);
  vi.spyOn(mastersApi, "draft").mockResolvedValue(syntheticDraft);
  vi.spyOn(mastersApi, "queryDraftRows").mockResolvedValue({
    context: {
      kind: "draft" as const,
      id: syntheticDraft.id,
      schema_id: syntheticDraft.schema.id,
      revision: 1,
    },
    total_count: 1,
    count: 1,
    page: 1,
    page_size: 50,
    next_page: null,
    previous_page: null,
    results: [{ id: "row", values: { [keyId]: "001" } }],
  });
  const upload = vi.spyOn(mastersApi, "createImport");
  render(
    <RouterProvider
      router={createMemoryRouter([
        {
          path: "/",
          element: (
            <MasterEditorPage
              masterId={syntheticMaster.id}
              documentId={syntheticDraft.id}
              mode="draft"
              me={syntheticMe}
            />
          ),
        },
      ])}
    />,
  );
  await screen.findByRole("grid");
  for (const name of [
    "Exportar documento completo",
    "Descargar plantilla Excel",
    "Subir Excel o CSV",
  ])
    expect(screen.getByRole("button", { name }).textContent).toBe(name);
  expect(
    screen.queryByRole("button", { name: "Actualizar lectura" }),
  ).toBeNull();
  expect(screen.queryByLabelText("Archivo CSV o XLSX")).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Subir Excel o CSV" }),
  );
  await screen.findByRole("dialog", { name: "Subir Excel o CSV" });
  expect(screen.getAllByLabelText("Archivo CSV o XLSX")).toHaveLength(1);
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(upload).not.toHaveBeenCalled();
});
it.each(["source", "version", "draft"] as const)(
  "consulta %s muestra progreso de exportación y conserva su contexto",
  async (kind) => {
    vi.spyOn(mastersApi, "get").mockResolvedValue(syntheticMaster);
    vi.spyOn(mastersApi, "draft").mockResolvedValue(syntheticDraft);
    vi.spyOn(mastersApi, "version").mockResolvedValue(syntheticVersion);
    vi.spyOn(mastersApi, "periods").mockResolvedValue({
      results: [
        {
          year: 2026,
          periods: [
            {
              period: "2026-10",
              sources: kind === "source" ? [syntheticSource] : [],
              versions: kind === "version" ? [syntheticVersion] : [],
              drafts: kind === "draft" ? [syntheticDraft] : [],
            },
          ],
        },
      ],
    });
    const rows = {
      context: {
        kind: "draft" as const,
        id: syntheticDraft.id,
        schema_id: syntheticDraft.schema.id,
        revision: 1,
      },
      total_count: 0,
      count: 0,
      page: 1,
      page_size: 50,
      next_page: null,
      previous_page: null,
      results: [],
    };
    vi.spyOn(mastersApi, "querySourceRows").mockResolvedValue({
      ...rows,
      source_id: syntheticSource.id,
      schema: syntheticDraft.schema,
    });
    vi.spyOn(mastersApi, "queryVersionRows").mockResolvedValue(rows);
    vi.spyOn(mastersApi, "queryDraftRows").mockResolvedValue(rows);
    let finish!: (value: Blob) => void;
    const exporter = vi
      .spyOn(
        mastersApi,
        kind === "source"
          ? "exportSource"
          : kind === "version"
            ? "exportVersion"
            : "exportDraft",
      )
      .mockImplementation((_master, _document, report) => {
        report?.({ phase: "download", loaded: 5, total: 10 });
        return new Promise((resolve) => {
          finish = resolve;
        });
      });
    const save = vi
      .spyOn(download, "saveWorkbook")
      .mockImplementation(() => {});
    render(
      <MemoryRouter>
        <MasterReadPage
          masterId={syntheticMaster.id}
          documentId={
            kind === "source"
              ? syntheticSource.id
              : kind === "version"
                ? syntheticVersion.id
                : syntheticDraft.id
          }
          kind={kind}
          me={syntheticMe}
        />
      </MemoryRouter>,
    );
    const grid = await screen.findByRole("grid");
    const sheet = grid.closest(".master-sheet")!;
    const exporterButton = screen.getByText("Exportar documento completo");
    const panel = exporterButton.closest(".master-document-panel")!;
    expect(panel.closest("details")?.open).toBe(false);
    expect(panel.contains(sheet)).toBe(false);
    expect(sheet.querySelector("footer .pagination")).toBeTruthy();
    await userEvent.click(screen.getByText("Documento y operaciones"));
    expect(panel.closest("details")?.open).toBe(true);
    await userEvent.click(exporterButton);
    const progress = await screen.findByRole("progressbar", {
      name: "Recibiendo archivo",
    });
    expect(progress.getAttribute("value")).toBe("5");
    expect(progress.getAttribute("max")).toBe("10");
    const blob = new Blob(["synthetic-export"]);
    await act(async () => finish(blob));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(blob, "maestra-2026-10.xlsx"),
    );
    expect(exporter).toHaveBeenCalledOnce();
    expect(screen.queryByRole("progressbar")).toBeNull();
  },
);
