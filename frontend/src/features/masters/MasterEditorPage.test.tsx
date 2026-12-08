// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
  fireEvent,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { MasterEditorPage } from "./MasterEditorPage";
import { mastersApi } from "./api";
import * as download from "./download";
import { api, ApiError } from "../../shared/api/accessClient";
import {
  syntheticMaster,
  syntheticMe,
  syntheticDraft,
  syntheticImport,
  syntheticVersion,
  syntheticSource,
  syntheticDraftBatch,
  masterId,
  draftId,
  importId,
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

  vi.spyOn(mastersApi, "get").mockResolvedValue(syntheticMaster);
  vi.spyOn(mastersApi, "draft").mockResolvedValue(syntheticDraft);
  vi.spyOn(mastersApi, "import").mockResolvedValue(syntheticImport);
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
    results: [{ id: "row-a", values: { [keyId]: "001", [textId]: "Texto" } }],
  });
  vi.spyOn(mastersApi, "queryImportRows").mockResolvedValue({
    context: {
      kind: "draft" as const,
      id: syntheticDraft.id,
      schema_id: syntheticDraft.schema.id,
      revision: 1,
    },
    total_count: 2,
    count: 2,
    page: 1,
    page_size: 50,
    next_page: null,
    previous_page: null,
    results: [
      {
        id: "row-a",
        source_row_number: 2,
        values: { [keyId]: "001" },
        diagnostics: syntheticImport.diagnostics,
      },
      {
        id: "row-b",
        source_row_number: 3,
        values: { [keyId]: "001" },
        diagnostics: syntheticImport.diagnostics,
      },
    ],
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it("espera la revisión del propietario y recupera un409 con la revisión nueva", async () => {
  let finish!: (draft: typeof syntheticDraft) => void;
  vi.mocked(mastersApi.draft).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const rows = vi.mocked(mastersApi.queryDraftRows);
  const page = await rows.getMockImplementation()!(masterId, draftId, {
    expected_revision: 1,
    page: 1,
    page_size: 50,
  });
  rows.mockImplementation(async (_master, _draft, body) => {
    if (body.expected_revision === 1) throw new ApiError(409, "conflict");
    expect(body.expected_revision).toBe(2);
    return { ...page, context: { ...page.context, revision: 2 } };
  });
  editor();
  await act(async () => {});
  expect(rows).not.toHaveBeenCalled();
  await act(async () => finish(syntheticDraft));
  await screen.findByRole("button", { name: "Reintentar filas" });
  vi.mocked(mastersApi.draft).mockResolvedValue({
    ...syntheticDraft,
    revision: 2,
  });
  await userEvent.click(
    screen.getByRole("button", { name: "Reintentar filas" }),
  );
  await screen.findByRole("grid");
  expect(rows.mock.calls.map((call) => call[2].expected_revision)).toEqual([
    1, 2,
  ]);
});
it("la recuperación de facetas guarda el buffer antes de actualizar el documento", async () => {
  const values = vi
    .mocked(mastersApi.draftColumnValues)
    .mockRejectedValue(new ApiError(409, "conflict"));
  const batch = vi
    .spyOn(mastersApi, "batchDraft")
    .mockResolvedValue(syntheticDraftBatch);
  editor();
  await screen.findByRole("grid");
  await userEvent.dblClick(
    screen.getByRole("button", { name: "Código, fila 1: 001" }),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
    target: { value: "002" },
  });
  await userEvent.click(
    screen.getByRole("button", { name: "Filtrar columna Código" }),
  );
  await screen.findByRole("button", {
    name: "Actualizar lectura del documento",
  });
  expect(values).toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Actualizar lectura del documento" }),
  );
  await screen.findByRole("dialog", { name: "Cambios sin guardar" });
  expect(batch).not.toHaveBeenCalled();
  vi.mocked(mastersApi.draft).mockResolvedValue({
    ...syntheticDraft,
    revision: 2,
  });
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar y continuar" }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Cambios sin guardar" }),
    ).toBeNull(),
  );
  expect(batch).toHaveBeenCalledTimes(1);
  expect(batch.mock.calls[0][2]).toMatchObject({ expected_revision: 1 });
  await waitFor(() =>
    expect(mastersApi.queryDraftRows).toHaveBeenLastCalledWith(
      masterId,
      draftId,
      expect.objectContaining({ expected_revision: 2 }),
      expect.any(AbortSignal),
    ),
  );
});
it.each(["success", "error"] as const)(
  "mantiene la franja de feedback y la hoja al filtrar con respuesta%s",
  async (outcome) => {
    const original = {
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
        {
          id: "row-a",
          source_row_number: 2,
          values: { [keyId]: "001" },
          diagnostics: [],
        },
      ],
    };
    let resolve!: (
      value: Awaited<ReturnType<typeof mastersApi.queryImportRows>>,
    ) => void;
    let reject!: (error: Error) => void;
    vi.mocked(mastersApi.queryImportRows)
      .mockResolvedValueOnce(original)
      .mockImplementationOnce(
        () =>
          new Promise((done, fail) => {
            resolve = done;
            reject = fail;
          }),
      );
    editor("import");
    const grid = await screen.findByRole("grid");
    const sheet = grid.closest(".master-sheet");
    const feedback = screen.getByRole("region", {
      name: "Estado de la consulta de filas",
    });
    expect(feedback.nextElementSibling).toBe(sheet);
    await userEvent.click(
      screen.getByRole("button", { name: /^Filtrar columna Código/ }),
    );
    await userEvent.type(
      screen.getByLabelText("Buscar valores"),
      "sin coincidencias",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Seleccionar búsqueda completa" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Aplicar" }).matches(":disabled"),
      ).toBe(false),
    );
    await userEvent.click(screen.getByRole("button", { name: "Aplicar" }));
    expect(
      screen.getByRole("region", { name: "Estado de la consulta de filas" }),
    ).toBe(feedback);
    expect(feedback.nextElementSibling).toBe(sheet);
    expect(screen.getByRole("grid")).toBe(grid);
    expect(feedback.textContent).toContain("consulta anterior");
    await act(async () => {
      if (outcome === "success")
        resolve({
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
        });
      else reject(new ApiError(503, "service_unavailable"));
    });
    expect(
      screen.getByRole("region", { name: "Estado de la consulta de filas" }),
    ).toBe(feedback);
    expect(feedback.nextElementSibling).toBe(sheet);
    expect(screen.getByRole("grid")).toBe(grid);
    if (outcome === "error") {
      expect(
        feedback.contains(
          screen.getByRole("button", { name: "Reintentar filas" }),
        ),
      ).toBe(true);
      expect(feedback.textContent).toContain("Se muestran filas anteriores.");
    } else expect(feedback.textContent).toContain("0 filas en esta consulta.");
  },
);
it("retirar una columna elimina su filtro y relee con la estructura nueva", async () => {
  const update = vi.spyOn(mastersApi, "updateField").mockResolvedValue({
    ...syntheticDraft,
    revision: 2,
    schema: {
      ...syntheticDraft.schema,
      fields: syntheticDraft.schema.fields.map((field) =>
        field.id === textId ? { ...field, retired: true } : field,
      ),
    },
  });
  editor();
  await screen.findByRole("grid");
  await userEvent.click(
    screen.getByRole("button", { name: /^Filtrar columna Descripción/ }),
  );
  await userEvent.type(screen.getByLabelText("Buscar valores"), "Texto");
  await userEvent.click(
    screen.getByRole("button", { name: "Seleccionar búsqueda completa" }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Aplicar" }).matches(":disabled"),
    ).toBe(false),
  );
  await userEvent.click(screen.getByRole("button", { name: "Aplicar" }));
  await waitFor(() =>
    expect(mastersApi.queryDraftRows).toHaveBeenCalledTimes(2),
  );
  await userEvent.click(screen.getByText("Cambiar estructura de columnas"));
  await userEvent.selectOptions(
    screen.getByLabelText("Cambio de estructura"),
    "retire",
  );
  await userEvent.type(
    screen.getByLabelText("Contraseña actual"),
    "solo-prueba-local",
  );
  await userEvent.click(
    screen.getByRole("checkbox", { name: /He revisado la columna afectada/ }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar cambio de columnas" }),
  );
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(mastersApi.queryDraftRows).toHaveBeenLastCalledWith(
      masterId,
      draftId,
      expect.objectContaining({
        page: 1,
        expected_revision: 2,
        column_filters: {},
        column_filters_v2: { version: 2, columns: {} },
      }),
      expect.any(AbortSignal),
    ),
  );
  expect(document.querySelectorAll("[data-filter-active]").length).toBe(0);
});
it("clona una versión a otro periodo sin editar el histórico", async () => {
  vi.spyOn(mastersApi, "version").mockResolvedValue(syntheticVersion);
  vi.spyOn(mastersApi, "queryVersionRows").mockResolvedValue({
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
  });
  const clone = vi
    .spyOn(mastersApi, "createDraft")
    .mockResolvedValue({ ...syntheticDraft, period: "2026-11" });
  const versionPath = `/masters/${masterId}/versions/${syntheticVersion.id}`;
  const router = createMemoryRouter(
    [
      {
        path: versionPath,
        element: (
          <MasterEditorPage
            mode="version"
            masterId={masterId}
            documentId={syntheticVersion.id}
            me={syntheticMe}
          />
        ),
      },
      {
        path: `/masters/${masterId}/drafts/${draftId}`,
        element: <h1>Borrador independiente</h1>,
      },
    ],
    { initialEntries: [versionPath] },
  );
  render(<RouterProvider router={router} />);
  await screen.findByRole("grid");
  await userEvent.click(screen.getByText("Crear borrador desde esta versión"));
  fireEvent.change(screen.getByLabelText("Periodo del nuevo borrador"), {
    target: { value: "2026-11" },
  });
  await userEvent.click(
    screen.getByRole("checkbox", {
      name: /Confirmo crear un borrador independiente/,
    }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Crear borrador desde versión" }),
  );
  await screen.findByRole("heading", { name: "Borrador independiente" });
  expect(clone).toHaveBeenCalledWith(masterId, {
    expected_revision: 1,
    base_version_id: syntheticVersion.id,
    period: "2026-11",
  });
  expect(syntheticVersion.period).toBe("2026-10");
});
it("retiene filas y su numeración al cambiar de página hasta recibir la consulta nueva", async () => {
  let done!: (
    value: Awaited<ReturnType<typeof mastersApi.queryDraftRows>>,
  ) => void;
  vi.mocked(mastersApi.queryDraftRows)
    .mockResolvedValueOnce({
      context: {
        kind: "draft" as const,
        id: syntheticDraft.id,
        schema_id: syntheticDraft.schema.id,
        revision: 1,
      },
      total_count: 51,
      count: 51,
      page: 1,
      page_size: 50,
      next_page: 2,
      previous_page: null,
      results: [{ id: "first", values: { [keyId]: "001" } }],
    })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          done = resolve;
        }),
    );
  editor();
  const grid = await screen.findByRole("grid");
  const sheet = grid.closest(".master-sheet")!;
  const documentPanel = screen
    .getByText("Validar y publicar")
    .closest(".master-document-panel")!;
  expect(documentPanel.closest("details")?.open).toBe(false);
  expect(documentPanel.contains(sheet)).toBe(false);
  expect(
    screen.getByRole("navigation", { name: "Ruta de Maestras" }).textContent,
  ).not.toContain(syntheticMaster.name);
  expect(
    screen.getByRole("button", { name: "Siguiente" }).closest("footer"),
  ).toBe(sheet.querySelector("footer"));
  await userEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  expect(screen.getByRole("grid")).toBe(grid);
  expect(
    screen.getByRole("button", { name: "Código, fila 1: 001" }),
  ).toBeTruthy();
  await act(async () =>
    done({
      context: {
        kind: "draft" as const,
        id: syntheticDraft.id,
        schema_id: syntheticDraft.schema.id,
        revision: 1,
      },
      total_count: 51,
      count: 51,
      page: 2,
      page_size: 50,
      next_page: null,
      previous_page: 1,
      results: [{ id: "last", values: { [keyId]: "051" } }],
    }),
  );
  await screen.findByRole("button", { name: "Código, fila 51: 051" });
});
it("una versión conserva su estructura y solo ofrece lectura/exportación", async () => {
  vi.spyOn(mastersApi, "version").mockResolvedValue(syntheticVersion);
  vi.spyOn(mastersApi, "queryVersionRows").mockResolvedValue({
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
      { id: "history", values: { [keyId]: "0001", [textId]: "Histórico" } },
    ],
  });
  const blob = new Blob(["xlsx sintético"]);
  const exported = vi
    .spyOn(mastersApi, "exportVersion")
    .mockResolvedValue(blob);
  const save = vi.spyOn(download, "saveWorkbook").mockImplementation(() => {});
  const router = createMemoryRouter([
    {
      path: "*",
      element: (
        <MasterEditorPage
          mode="version"
          masterId={masterId}
          documentId={syntheticVersion.id}
          me={syntheticMe}
        />
      ),
    },
  ]);
  render(<RouterProvider router={router} />);
  await screen.findByRole("grid");
  expect(
    screen.getByRole("columnheader", { name: "Descripción" }),
  ).toBeTruthy();
  expect(screen.queryByText("Cambiar estructura de columnas")).toBeNull();
  expect(screen.queryByText("Subir Excel o CSV")).toBeNull();
  expect(screen.queryByRole("button", { name: "Guardar cambios" })).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Exportar documento completo" }),
  );
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(blob, "maestra-2026-10-datos.xlsx"),
  );
  expect(exported).toHaveBeenCalledWith(
    masterId,
    syntheticVersion.id,
    expect.any(Function),
    expect.any(AbortSignal),
  );
});
it("importador sin edición puede confirmar datos válidos sin corregir filas", async () => {
  vi.mocked(mastersApi.get).mockResolvedValue({
    ...syntheticMaster,
    available_operations: ["masters.read", "masters.import"],
  });
  vi.mocked(mastersApi.import).mockResolvedValue({
    ...syntheticImport,
    error_count: 0,
    can_confirm: true,
    diagnostics: [],
  });
  editor("import");
  await screen.findByRole("grid");
  expect(screen.queryByRole("button", { name: "Retirar fila 1" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Guardar cambios" })).toBeNull();
  expect(
    screen
      .getByRole("button", { name: "Confirmar reemplazo del borrador" })
      .matches(":disabled"),
  ).toBe(false);
});
it("responsable con publicación sin edición publica una revisión validada sin pedir permiso de editar", async () => {
  vi.mocked(mastersApi.draft).mockResolvedValue({
    ...syntheticDraft,
    validated_revision: 1,
  });
  vi.mocked(mastersApi.get).mockResolvedValue({
    ...syntheticMaster,
    responsible: { id: "other", display_name: "Primera persona designada" },
    responsibles: [
      { id: "other", display_name: "Primera persona designada" },
      { id: syntheticMe.user.id, display_name: syntheticMe.user.display_name },
    ],
    available_operations: ["masters.read", "masters.publish"],
  });
  editor();
  await screen.findByRole("grid");
  expect(screen.queryByRole("button", { name: "Validar borrador" })).toBeNull();
  expect(
    screen
      .getByRole("button", { name: "Publicar versión" })
      .matches(":disabled"),
  ).toBe(false);
});
it.each([null, 0])(
  "no permite publicar si validated_revision es%s aunque el contenido sea válido",
  async (validated_revision) => {
    vi.mocked(mastersApi.get).mockResolvedValue({
      ...syntheticMaster,
      available_operations: ["masters.read", "masters.publish"],
    });
    vi.mocked(mastersApi.draft).mockResolvedValue({
      ...syntheticDraft,
      validated_revision,
    });
    const publish = vi.spyOn(mastersApi, "publish");
    editor();
    await screen.findByRole("grid");
    const button = screen.getByRole("button", { name: "Publicar versión" });
    expect(button.matches(":disabled")).toBe(true);
    await userEvent.click(button);
    expect(publish).not.toHaveBeenCalled();
  },
);
it.each([401, 403, 404])(
  "retira datos aceptados si la recarga termina en%s",
  async (status) => {
    vi.mocked(mastersApi.queryDraftRows)
      .mockResolvedValueOnce({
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
        results: [{ id: "row-a", values: { [keyId]: "001" } }],
      })
      .mockRejectedValue(new ApiError(status, "not_found"));
    vi.spyOn(mastersApi, "batchDraft").mockResolvedValue(syntheticDraftBatch);
    editor();
    await screen.findByRole("grid");
    await userEvent.dblClick(
      screen.getByRole("button", { name: "Código, fila 1: 001" }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
      target: { value: "002" },
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Guardar cambios" }),
    );
    await waitFor(() => expect(screen.queryByRole("grid")).toBeNull());
    expect(
      screen.queryByRole("button", { name: "Código, fila 1: 002" }),
    ).toBeNull();
  },
);
it("salta a una observación global en otra página y enfoca su fila real", async () => {
  const observation = {
    code: "blank_value" as const,
    severity: "warning" as const,
    row_id: "target-row",
    row_position: 51,
    source_row_number: 83,
    field_id: keyId,
    column_number: 1,
  };
  vi.spyOn(mastersApi, "importDiagnostics").mockResolvedValue({
    revision: syntheticImport.revision,
    draft_revision: syntheticImport.draft_revision,
    schema_id: syntheticImport.schema.id,
    count: 1,
    first_issue: observation,
    next: null,
    previous: null,
    results: [observation],
  });
  const read = vi
    .mocked(mastersApi.queryImportRows)
    .mockImplementation(async (_master, _draft, _import, body) => ({
      context: {
        kind: "import",
        id: importId,
        schema_id: syntheticImport.schema.id,
        revision: syntheticImport.revision,
      },
      total_count: 51,
      count: 51,
      page: body.page ?? 1,
      page_size: 50,
      next_page: body.page === 2 ? null : 2,
      previous_page: body.page === 2 ? 1 : null,
      results: [
        {
          id: body.page === 2 ? "target-row" : "other-row",
          diagnostics: [],
          source_row_number: body.page === 2 ? 83 : 2,
          values: { [keyId]: body.page === 2 ? "TARGET" : "OTHER" },
        },
      ],
    }));
  editor("import");
  await screen.findByRole("grid");
  const documentSummary = screen.getByText("Documento y operaciones");
  if (!documentSummary.closest("details")?.open)
    await userEvent.click(documentSummary);
  await userEvent.click(
    screen.getByText("Observaciones completas por fila y columna"),
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Ir a la fila 51" }),
  );
  const target = await screen.findByRole("button", {
    name: "Código, fila 51: TARGET",
  });
  await waitFor(() => expect(document.activeElement).toBe(target));
  expect(read.mock.calls.at(-1)?.[3]).toMatchObject({
    page: 2,
    issue: "all",
    column_filters: {},
    column_filters_v2: { version: 2, columns: {} },
  });
});
it.each([403, 404, 409, 503])(
  "diagnósticos GET%s retira la hoja sólo cuando se pierde acceso",
  async (status) => {
    vi.spyOn(mastersApi, "importDiagnostics").mockRejectedValue(
      new ApiError(
        status,
        status === 403
          ? "permission_denied"
          : status === 404
            ? "not_found"
            : status === 409
              ? "conflict"
              : "service_unavailable",
      ),
    );
    editor("import");
    await screen.findByRole("grid");
    await userEvent.dblClick(
      screen.getByRole("button", { name: "Código, fila 1: 001" }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
      target: { value: "Propuesta privada" },
    });
    const documentSummary = screen.getByText("Documento y operaciones");
    if (!documentSummary.closest("details")?.open)
      await userEvent.click(documentSummary);
    await userEvent.click(
      screen.getByText("Observaciones completas por fila y columna"),
    );
    if ([403, 404].includes(status)) {
      await screen.findByText(
        /El acceso a este documento dejó de estar disponible/,
      );
      expect(screen.queryByRole("grid")).toBeNull();
      expect(
        screen.queryByRole("button", {
          name: /Código, fila 1: Propuesta privada/,
        }),
      ).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
    } else {
      await waitFor(() =>
        expect(
          screen.getAllByRole("alert").some((node) => !!node.textContent),
        ).toBe(true),
      );
      expect(screen.getByRole("grid")).toBeTruthy();
      expect(
        screen.getByRole("button", {
          name: "Código, fila 1: Propuesta privada",
        }),
      ).toBeTruthy();
    }
  },
);
function editor(
  mode: "draft" | "import" = "draft",
  onPublished?: () => Promise<void>,
) {
  const path =
    mode === "draft"
      ? `/masters/${masterId}/drafts/${draftId}`
      : `/masters/${masterId}/drafts/${draftId}/imports/${importId}`;
  const router = createMemoryRouter(
    [
      {
        path,
        element: (
          <MasterEditorPage
            masterId={masterId}
            documentId={mode === "draft" ? draftId : importId}
            draftId={draftId}
            mode={mode}
            me={syntheticMe}
            onPublished={onPublished}
          />
        ),
      },
      { path: "/masters", element: <h1>Catálogo</h1> },
      {
        path: `/masters/${masterId}/drafts/${draftId}/imports/:preview`,
        element: <h1>Edición de fuente preparada</h1>,
      },
      {
        path: `/masters/${masterId}/drafts/${draftId}`,
        element: <h1>Borrador confirmado</h1>,
      },
      {
        path: `/masters/${masterId}/versions/:id`,
        element: <h1>Versión publicada</h1>,
      },
    ],
    { initialEntries: ["/masters", path], initialIndex: 1 },
  );
  render(<RouterProvider router={router} />);
  return router;
}
it("corrige staging por retirada antes de confirmar y no publica automáticamente", async () => {
  const repaired = {
    ...syntheticImport,
    revision: 2,
    row_count: 1,
    error_count: 0,
    can_confirm: true,
    diagnostics: [],
  };
  const retire = vi
    .spyOn(mastersApi, "retireImportRow")
    .mockResolvedValue(repaired);
  vi.mocked(mastersApi.queryImportRows)
    .mockResolvedValueOnce({
      context: {
        kind: "draft" as const,
        id: syntheticDraft.id,
        schema_id: syntheticDraft.schema.id,
        revision: 1,
      },
      total_count: 2,
      count: 2,
      page: 1,
      page_size: 50,
      next_page: null,
      previous_page: null,
      results: [
        {
          id: "row-a",
          source_row_number: 2,
          values: { [keyId]: "001" },
          diagnostics: syntheticImport.diagnostics,
        },
        {
          id: "row-b",
          source_row_number: 3,
          values: { [keyId]: "001" },
          diagnostics: syntheticImport.diagnostics,
        },
      ],
    })
    .mockResolvedValue({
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
        {
          id: "row-a",
          source_row_number: 2,
          values: { [keyId]: "001" },
          diagnostics: [],
        },
      ],
    });
  const confirm = vi.spyOn(mastersApi, "confirmImport").mockResolvedValue({
    import: { ...repaired, status: "confirmed" },
    draft: { ...syntheticDraft, revision: 2 },
  });
  const publish = vi.spyOn(mastersApi, "publish");
  editor("import");
  await screen.findByRole("grid");
  expect(
    (
      screen.getByRole("button", {
        name: "Confirmar reemplazo del borrador",
      }) as HTMLButtonElement
    ).matches(":disabled"),
  ).toBe(true);
  await userEvent.click(screen.getByRole("button", { name: "Retirar fila 2" }));
  await userEvent.click(
    within(
      screen.getByRole("dialog", { name: "Confirmar retirada de fila" }),
    ).getByRole("button", { name: "Confirmar retirada de fila" }),
  );
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: "Confirmar reemplazo del borrador",
        }) as HTMLButtonElement
      ).matches(":disabled"),
    ).toBe(false),
  );
  expect(retire).toHaveBeenCalledWith(masterId, draftId, importId, "row-b", {
    expected_revision: 1,
    expected_draft_revision: 1,
  });
  await userEvent.click(
    screen.getByRole("checkbox", { name: /Confirmo reemplazar/ }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar reemplazo del borrador" }),
  );
  await screen.findByRole("heading", { name: "Borrador confirmado" });
  expect(confirm.mock.calls[0][3]).toMatchObject({
    expected_revision: 2,
    expected_draft_revision: 1,
    confirm_replace: true,
  });
  expect(confirm.mock.calls[0][3].request_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(publish).not.toHaveBeenCalled();
});
it("paginación conserva página y conteo durante edición local sin indicar actualización", async () => {
  vi.mocked(mastersApi.queryDraftRows).mockResolvedValue({
    context: {
      kind: "draft" as const,
      id: syntheticDraft.id,
      schema_id: syntheticDraft.schema.id,
      revision: 1,
    },
    total_count: 51,
    count: 51,
    page: 1,
    page_size: 50,
    next_page: 2,
    previous_page: null,
    results: [{ id: "row-a", values: { [keyId]: "001" } }],
  });
  const batch = vi.spyOn(mastersApi, "batchDraft");
  editor();
  await screen.findByRole("grid");
  const next = screen.getByRole("button", { name: "Siguiente" });
  expect(next.matches(":disabled")).toBe(false);
  await userEvent.dblClick(
    screen.getByRole("button", { name: "Código, fila 1: 001" }),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
    target: { value: "002" },
  });
  expect(next.matches(":disabled")).toBe(false);
  await userEvent.click(next);
  await screen.findByRole("dialog", { name: "Cambios sin guardar" });
  await userEvent.click(
    screen.getByRole("button", { name: "Continuar editando" }),
  );
  expect(screen.getByText("Página 1 · 51 resultados")).toBeTruthy();
  expect(screen.queryByText("Actualizando resultados…")).toBeNull();
  expect(batch).not.toHaveBeenCalled();
  expect(mastersApi.queryDraftRows).toHaveBeenCalledTimes(1);
  await userEvent.click(
    screen.getByRole("button", { name: "Descartar cambios" }),
  );
  expect(next.matches(":disabled")).toBe(false);
  expect(screen.getByText("Página 1 · 51 resultados")).toBeTruthy();
});
it("bloquea filtros/paginación y Atrás con una celda sin guardar", async () => {
  const update = vi.spyOn(mastersApi, "updateRow");
  const router = editor();
  await screen.findByRole("grid");
  await userEvent.dblClick(
    screen.getByRole("button", { name: "Código, fila 1: 001" }),
  );
  await userEvent.type(
    screen.getByRole("textbox", { name: "Valor de Código" }),
    "cambio",
  );
  expect(
    (
      screen.getByRole("button", {
        name: /^Filtrar columna Código/,
      }) as HTMLButtonElement
    ).matches(":disabled"),
  ).toBe(false);
  expect(
    (
      screen.getByRole("button", { name: "Siguiente" }) as HTMLButtonElement
    ).matches(":disabled"),
  ).toBe(true);
  await act(async () => router.navigate(-1));
  await screen.findByRole("dialog", { name: "Cambios sin guardar" });
  await userEvent.click(
    screen.getByRole("button", { name: "Continuar editando" }),
  );
  expect(
    screen.getByRole("button", { name: "Código, fila 1: 001cambio" }),
  ).toBeTruthy();
  await act(async () => router.navigate(-1));
  await userEvent.click(
    await screen.findByRole("button", { name: "Descartar y continuar" }),
  );
  await screen.findByRole("heading", { name: "Catálogo" });
  expect(update).not.toHaveBeenCalled();
});
it("una lectura sin edición no ofrece mutaciones", async () => {
  vi.mocked(mastersApi.get).mockResolvedValue({
    ...syntheticMaster,
    available_operations: ["masters.read"],
  });
  editor();
  await screen.findByRole("grid");
  await userEvent.dblClick(
    screen.getByRole("button", { name: "Código, fila 1: 001" }),
  );
  expect(screen.queryByRole("textbox", { name: "Valor de Código" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Guardar cambios" })).toBeNull();
  expect(screen.queryByText("Cambiar estructura de columnas")).toBeNull();
  expect(screen.queryByText("Subir Excel o CSV")).toBeNull();
  expect(screen.queryByRole("button", { name: "Publicar versión" })).toBeNull();
});
it("recupera borrador vacío desde fuente bloqueada compatible sin crear otro ni confirmar", async () => {
  vi.mocked(mastersApi.draft).mockResolvedValue({
    ...syntheticDraft,
    revision: 7,
    validation_summary: { ...syntheticDraft.validation_summary, row_count: 0 },
  });
  vi.mocked(mastersApi.queryDraftRows).mockResolvedValue({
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
  });
  vi.spyOn(mastersApi, "sources").mockResolvedValue({
    results: [
      {
        year: 2026,
        periods: [{ period: "2026-10", sources: [syntheticSource] }],
      },
    ],
  });
  const create = vi.spyOn(mastersApi, "createDraft");
  const confirm = vi.spyOn(mastersApi, "confirmImport");
  const publish = vi.spyOn(mastersApi, "publish");
  const preview = vi
    .spyOn(mastersApi, "createImport")
    .mockResolvedValue(syntheticImport);
  editor();
  await screen.findByRole("heading", { name: "Borrador sin datos" });
  expect(screen.getByRole("grid")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Agregar fila" })).toBeTruthy();
  expect(screen.queryByText(/Puedes editar según tus permisos/)).toBeNull();
  await screen.findByRole("option", { name: /original-sintetico.csv/ });
  await userEvent.click(
    screen.getByRole("button", {
      name: "Preparar edición de fuente en este borrador",
    }),
  );
  await screen.findByRole("heading", { name: "Edición de fuente preparada" });
  expect(preview).toHaveBeenCalledWith(
    masterId,
    draftId,
    {
      expected_revision: 7,
      source_id: syntheticSource.id,
      mode: "replace",
    },
    undefined,
    expect.any(AbortSignal),
  );
  expect(create).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});
it("un resultado vacío de búsqueda no se confunde con un borrador sin datos", async () => {
  vi.mocked(mastersApi.queryDraftRows)
    .mockResolvedValueOnce({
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
      results: [{ id: "row-a", values: { [keyId]: "001" } }],
    })
    .mockResolvedValue({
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
    });
  const sources = vi.spyOn(mastersApi, "sources");
  editor();
  await screen.findByRole("grid");
  await userEvent.click(
    screen.getByRole("button", { name: /^Filtrar columna Código/ }),
  );
  await userEvent.type(
    screen.getByLabelText("Buscar valores"),
    "sin coincidencias",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Seleccionar búsqueda completa" }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Aplicar" }).matches(":disabled"),
    ).toBe(false),
  );
  await userEvent.click(screen.getByRole("button", { name: "Aplicar" }));
  await screen.findByText("No hay filas que coincidan con esta consulta.");
  expect(
    screen.queryByRole("heading", { name: "Borrador sin datos" }),
  ).toBeNull();
  expect(sources).not.toHaveBeenCalled();
});
it("no ofrece fuentes de otro periodo ni estructura sin confirmar para recuperar vacío", async () => {
  vi.mocked(mastersApi.queryDraftRows).mockResolvedValue({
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
  });
  vi.spyOn(mastersApi, "sources").mockResolvedValue({
    results: [
      {
        year: 2026,
        periods: [
          {
            period: "2026-10",
            sources: [
              {
                ...syntheticSource,
                id: "incompatible",
                schema_id: "otra-estructura",
              },
            ],
          },
          {
            period: "2026-09",
            sources: [
              { ...syntheticSource, id: "otro-periodo", period: "2026-09" },
            ],
          },
        ],
      },
    ],
  });
  const preview = vi.spyOn(mastersApi, "createImport");
  editor();
  await screen.findByText(
    /No se ha confirmado la compatibilidad de la estructura/,
  );
  expect(
    screen.queryByRole("button", {
      name: "Preparar edición de fuente en este borrador",
    }),
  ).toBeNull();
  expect(
    screen.queryByLabelText("Fuente registrada para este periodo"),
  ).toBeNull();
  expect(
    screen.getByRole("link", { name: "Volver a fuentes y versiones" }),
  ).toBeTruthy();
  expect(preview).not.toHaveBeenCalled();
});
it("un borrador vacío de solo lectura no carga fuentes ni ofrece importación", async () => {
  vi.mocked(mastersApi.get).mockResolvedValue({
    ...syntheticMaster,
    available_operations: ["masters.read"],
  });
  vi.mocked(mastersApi.queryDraftRows).mockResolvedValue({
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
  });
  const sources = vi.spyOn(mastersApi, "sources");
  editor();
  await screen.findByRole("heading", { name: "Borrador sin datos" });
  expect(
    screen.queryByRole("link", { name: "Subir archivo a este borrador" }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: /Preparar edición de fuente/ }),
  ).toBeNull();
  expect(sources).not.toHaveBeenCalled();
});
it("reutiliza request_id al reintentar publicación tras503", async () => {
  vi.spyOn(mastersApi, "validate").mockResolvedValue({
    draft: { ...syntheticDraft, validated_revision: 1 },
    diagnostics: [],
    can_publish: true,
  });
  const publish = vi
    .spyOn(mastersApi, "publish")
    .mockRejectedValueOnce(new ApiError(503, "service_unavailable"))
    .mockResolvedValue(syntheticVersion);
  editor();
  await screen.findByRole("grid");
  await userEvent.click(
    screen.getByRole("button", { name: "Validar borrador" }),
  );
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: "Publicar versión",
        }) as HTMLButtonElement
      ).matches(":disabled"),
    ).toBe(false),
  );
  await userEvent.type(
    screen.getByLabelText("Motivo de publicación"),
    "Prueba sintética",
  );
  await userEvent.click(
    screen.getByRole("checkbox", { name: /He revisado el periodo/ }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Publicar versión" }),
  );
  await screen.findAllByText(/El servicio no está disponible/);
  await userEvent.click(
    screen.getByRole("button", { name: "Publicar versión" }),
  );
  await screen.findByRole("heading", { name: "Versión publicada" });
  expect(publish).toHaveBeenCalledTimes(2);
  expect(publish.mock.calls[1][2].request_id).toBe(
    publish.mock.calls[0][2].request_id,
  );
});
it("si batch se guarda pero GET falla conserva valor y revisión aceptados", async () => {
  vi.mocked(mastersApi.queryDraftRows)
    .mockResolvedValueOnce({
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
      results: [{ id: "row-a", values: { [keyId]: "001" } }],
    })
    .mockRejectedValue(new ApiError(503, "service_unavailable"));
  const update = vi
    .spyOn(mastersApi, "batchDraft")
    .mockResolvedValue(syntheticDraftBatch);
  editor();
  await screen.findByRole("grid");
  await userEvent.dblClick(
    screen.getByRole("button", { name: "Código, fila 1: 001" }),
  );
  await userEvent.clear(
    screen.getByRole("textbox", { name: "Valor de Código" }),
  );
  await userEvent.type(
    screen.getByRole("textbox", { name: "Valor de Código" }),
    "002",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  await screen.findByText(/Los cambios se guardaron, pero/);
  await screen.findByRole("button", { name: "Código, fila 1: 002" });
  expect(update).toHaveBeenCalledOnce();
  expect(screen.getByText(/Revisión 2\. Puedes editar/)).toBeTruthy();
});
