// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
  act,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { MasterEditorPage } from "./MasterEditorPage";
import { mastersApi } from "./api";
import { api, ApiError, type Body } from "../../shared/api/accessClient";
import {
  syntheticMaster,
  syntheticMe,
  syntheticDraft,
  syntheticImport,
  syntheticDraftBatch,
  syntheticImportBatch,
  masterId,
  draftId,
  importId,
  keyId,
  textId,
  periodId,
} from "./testFixtures";
const initial = {
  context: {
    kind: "draft" as const,
    id: draftId,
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
      values: { [keyId]: "001", [textId]: "Anterior", [periodId]: "202610" },
    },
  ],
};
type DraftBody = Extract<Body<"batchMasterDraftRows">, { request_id: string }>;
beforeEach(() => {
  vi.spyOn(mastersApi, "get").mockResolvedValue(syntheticMaster);
  vi.spyOn(mastersApi, "draft")
    .mockResolvedValueOnce(syntheticDraft)
    .mockResolvedValue({
      ...syntheticDraft,
      revision: 2,
      validated_revision: null,
    });
  vi.spyOn(mastersApi, "queryDraftRows").mockResolvedValue(initial);
  vi.spyOn(mastersApi, "sources").mockResolvedValue({ results: [] });
  vi.spyOn(mastersApi, "import")
    .mockResolvedValueOnce(syntheticImport)
    .mockResolvedValue({ ...syntheticImport, revision: 2, can_confirm: false });
  vi.spyOn(mastersApi, "queryImportRows").mockResolvedValue({
    ...initial,
    context: {
      kind: "import",
      id: importId,
      schema_id: syntheticImport.schema.id,
      revision: 1,
    },
    total_count: 2,
    count: 2,
    results: initial.results.map((row) => ({
      ...row,
      source_row_number: 2,
      diagnostics: [],
    })),
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
function editor(mode: "draft" | "import" = "draft") {
  render(
    <RouterProvider
      router={createMemoryRouter([
        {
          path: "*",
          element: (
            <MasterEditorPage
              masterId={masterId}
              documentId={mode === "draft" ? draftId : importId}
              draftId={draftId}
              mode={mode}
              me={syntheticMe}
            />
          ),
        },
      ])}
    />,
  );
}
it("POST único reconoce cambios antes del GET y conserva overlay de celdas y filas nuevas", async () => {
  let resolve!: (
    value: Awaited<ReturnType<typeof mastersApi.queryDraftRows>>,
  ) => void;
  vi.mocked(mastersApi.queryDraftRows)
    .mockResolvedValueOnce(initial)
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
  const batch = vi
    .spyOn(mastersApi, "batchDraft")
    .mockImplementation(async (_master, _draft, input) => ({
      ...syntheticDraftBatch,
      request_id: (input as DraftBody).request_id,
      created_ids: (input as DraftBody).creates.map((row) => row.id),
    }));
  const single = vi.spyOn(mastersApi, "updateRow");
  const create = vi.spyOn(mastersApi, "addRow");
  editor();
  await screen.findByRole("grid");
  await userEvent.dblClick(
    screen.getByRole("button", { name: "Código, fila 1: 001" }),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
    target: { value: "0003" },
  });
  expect(
    screen.getByRole("button", { name: "Agregar fila" }).matches(":disabled"),
  ).toBe(false);
  await userEvent.click(screen.getByRole("button", { name: "Agregar fila" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
    target: { value: "0002" },
  });
  expect(batch).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  await screen.findByRole("button", { name: "Código, fila 2: 0002" });
  expect(
    within(
      screen.getByRole("group", { name: "Controles de edición" }),
    ).getByText("Sin cambios pendientes"),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Periodo, fila 2: 202610" }),
  ).toBeTruthy();
  const body = batch.mock.calls[0][2] as DraftBody;
  expect(body.request_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(body.expected_revision).toBe(1);
  expect(body.updates).toEqual([{ id: "row-a", values: { [keyId]: "0003" } }]);
  expect(body.creates[0].values).toEqual({ [keyId]: "0002", [textId]: "" });
  await act(async () =>
    resolve({
      ...initial,
      count: 2,
      results: [
        {
          ...initial.results[0],
          values: { ...initial.results[0].values, [keyId]: "0003" },
        },
        {
          id: body.creates[0].id,
          values: { [keyId]: "0002", [periodId]: "202610", [textId]: "" },
        },
      ],
    }),
  );
  expect(batch).toHaveBeenCalledTimes(1);
  expect(single).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});
it("error de red reenvía mismo request_id y payload sin permitir editar ni duplicar creates", async () => {
  const batch = vi
    .spyOn(mastersApi, "batchDraft")
    .mockRejectedValueOnce(new TypeError("fallo sintético de red"))
    .mockImplementationOnce(async (_master, _draft, input) => ({
      ...syntheticDraftBatch,
      request_id: (input as DraftBody).request_id,
      created_ids: (input as DraftBody).creates.map((row) => row.id),
    }));
  editor();
  await screen.findByRole("grid");
  await userEvent.click(screen.getByRole("button", { name: "Agregar fila" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
    target: { value: "0002" },
  });
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  const retry = await screen.findByRole("button", {
    name: "Reintentar guardado",
  });
  expect(
    screen
      .getByRole("button", { name: "Descartar cambios" })
      .matches(":disabled"),
  ).toBe(true);
  await userEvent.click(retry);
  await waitFor(() => expect(batch).toHaveBeenCalledTimes(2));
  expect(batch.mock.calls[1][2]).toEqual(batch.mock.calls[0][2]);
});
it("guardado confirmado con lectura fallida bloquea nuevas ediciones hasta actualizar", async () => {
  vi.mocked(mastersApi.queryDraftRows)
    .mockResolvedValueOnce(initial)
    .mockRejectedValue(new ApiError(503, "service_unavailable"));
  const batch = vi
    .spyOn(mastersApi, "batchDraft")
    .mockImplementation(async (_master, _draft, input) => ({
      ...syntheticDraftBatch,
      request_id: (input as DraftBody).request_id,
      created_ids: (input as DraftBody).creates.map((row) => row.id),
    }));
  editor();
  await screen.findByRole("grid");
  await userEvent.click(screen.getByRole("button", { name: "Agregar fila" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
    target: { value: "0002" },
  });
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  await screen.findByText(
    /Los cambios se guardaron, pero está pendiente actualizar/,
  );
  expect(
    screen.getByRole("button", { name: "Código, fila 2: 0002" }),
  ).toBeTruthy();
  expect(
    screen
      .getByRole("button", { name: "Guardar cambios" })
      .matches(":disabled"),
  ).toBe(true);
  expect(
    screen.getByRole("button", { name: "Agregar fila" }).matches(":disabled"),
  ).toBe(true);
  vi.mocked(mastersApi.queryDraftRows).mockResolvedValue({
    ...initial,
    context: { ...initial.context, revision: 2 },
  });
  await userEvent.click(
    screen.getByRole("button", { name: "Actualizar lectura" }),
  );
  await waitFor(() => {
    expect(
      screen.getByRole("button", { name: "Agregar fila" }).matches(":disabled"),
    ).toBe(false);
  });
  expect(batch).toHaveBeenCalledTimes(1);
});
it("fila nueva de previsualización guarda con ambas revisiones sin confirmar ni publicar", async () => {
  const batch = vi
    .spyOn(mastersApi, "batchImport")
    .mockResolvedValue(syntheticImportBatch);
  const confirm = vi.spyOn(mastersApi, "confirmImport");
  const publish = vi.spyOn(mastersApi, "publish");
  const single = vi.spyOn(mastersApi, "updateImportRow");
  editor("import");
  await screen.findByRole("grid");
  await userEvent.click(screen.getByRole("button", { name: "Agregar fila" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
    target: { value: "0003" },
  });
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  await waitFor(() => expect(batch).toHaveBeenCalledTimes(1));
  expect(batch.mock.calls[0].slice(0, 3)).toEqual([
    masterId,
    draftId,
    importId,
  ]);
  expect(batch.mock.calls[0][3]).toEqual(
    expect.objectContaining({
      expected_revision: 1,
      expected_draft_revision: 1,
      creates: [
        { id: expect.any(String), values: { [keyId]: "0003", [textId]: "" } },
      ],
    }),
  );
  expect(single).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});
it("borrador vacío permite agregar el primer registro y guardarlo mediante creates", async () => {
  vi.mocked(mastersApi.queryDraftRows)
    .mockResolvedValueOnce({
      ...initial,
      total_count: 0,
      count: 0,
      results: [],
    })
    .mockResolvedValue(initial);
  vi.mocked(mastersApi.draft)
    .mockResolvedValueOnce({
      ...syntheticDraft,
      validation_summary: {
        ...syntheticDraft.validation_summary,
        row_count: 0,
      },
    })
    .mockResolvedValue({ ...syntheticDraft, revision: 2 });
  const batch = vi
    .spyOn(mastersApi, "batchDraft")
    .mockResolvedValue(syntheticDraftBatch);
  editor();
  await screen.findByRole("heading", { name: "Borrador sin datos" });
  await userEvent.click(screen.getByRole("button", { name: "Agregar fila" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
    target: { value: "0001" },
  });
  await userEvent.keyboard("{Tab}");
  fireEvent.change(
    screen.getByRole("textbox", { name: "Valor de Descripción" }),
    { target: { value: "Primer registro" } },
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  await waitFor(() => expect(batch).toHaveBeenCalledTimes(1));
  expect((batch.mock.calls[0][2] as DraftBody).creates[0].values).toEqual({
    [keyId]: "0001",
    [textId]: "Primer registro",
  });
});
