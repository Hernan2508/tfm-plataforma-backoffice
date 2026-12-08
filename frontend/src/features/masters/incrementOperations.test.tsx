// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { components } from "../../contract";
import { api, ApiError } from "../../shared/api/accessClient";
import { OwnOperationsPage, operationTarget } from "./OwnOperationsPage";
import {
  downloadOperationJob,
  exportImportDiagnostics,
  operationJobsApi,
} from "./operationJobs";
import { mastersApi } from "./api";
import { syntheticDraft, syntheticImport, syntheticMe } from "./testFixtures";
import { MasterImportObservations } from "./MasterImportObservations";
import { MasterGrid } from "./MasterGrid";
import { useLayoutEffect, useRef, useState } from "react";
import { MasterDialog } from "./MasterDialog";
type Item = components["schemas"]["OwnOperationJobListItem"];
it.each(["csrf_failed", "permission_denied"])(
  "contraste403 %s distingue CSRF de pérdida de permiso",
  async (code) => {
    const field = syntheticDraft.schema.fields[1];
    const context = {
      kind: "draft" as const,
      draft_id: "draft",
      base_revision: 1,
    };
    const save = vi.fn().mockRejectedValue(new ApiError(409, "conflict"));
    const denied = vi.fn();
    const compare = vi
      .spyOn(mastersApi, "previewConflicts")
      .mockRejectedValueOnce(new ApiError(403, code))
      .mockImplementation(async (_id, body) => ({
        context: body.context,
        current_revision: 2,
        current_draft_revision: 2,
        schema: syntheticDraft.schema,
        base_source: "client_supplied_reference",
        requested_rows: body.changes.length,
        returned_rows: body.changes.length,
        rows: body.changes.map((row) => ({
          row_id: row.row_id,
          state: "present",
          cells: row.cells.map((cell) => ({
            ...cell,
            current: "Remoto",
            field_state: "active",
          })),
        })),
      }));
    function Sheet() {
      const [lost, setLost] = useState(false);
      return lost ? (
        <p>Hoja retirada</p>
      ) : (
        <MasterGrid
          masterId="master"
          conflictContext={context}
          fields={syntheticDraft.schema.fields}
          rows={[{ id: "row", values: { [field.id]: "Referencia" } }]}
          readOnly={false}
          onSaveChanges={save}
          onAccessLost={() => {
            denied();
            setLost(true);
          }}
        />
      );
    }
    render(<Sheet />);
    await userEvent.dblClick(
      screen.getByRole("button", {
        name: `${field.label}, fila 1: Referencia`,
      }),
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: `Valor de ${field.label}` }),
      { target: { value: "Propuesta" } },
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Guardar cambios" }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Comparar con servidor" }),
    );
    if (code === "permission_denied") {
      await screen.findByText("Hoja retirada");
      expect(denied).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("grid")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
    } else {
      await screen.findByRole("button", { name: "Reintentar comparación" });
      expect(denied).not.toHaveBeenCalled();
      expect(
        screen.getByRole("dialog", { name: "Comparación del conflicto" }),
      ).toBeTruthy();
      expect(compare).toHaveBeenCalledTimes(1);
      await userEvent.click(
        screen.getByRole("button", { name: "Reintentar comparación" }),
      );
      await screen.findByText("Remoto");
      expect(compare.mock.calls[1][1]).toEqual(compare.mock.calls[0][1]);
      await userEvent.click(
        screen.getByRole("button", { name: "Cerrar comparación" }),
      );
      expect(
        screen.getByRole("button", {
          name: `${field.label}, fila 1: Propuesta`,
        }),
      ).toBeTruthy();
    }
    expect(save).toHaveBeenCalledTimes(1);
  },
);
it("compara tres valores después de409 y conserva el buffer sin guardar otra vez", async () => {
  const field = syntheticDraft.schema.fields[1];
  const context = {
    kind: "draft" as const,
    draft_id: "draft",
    base_revision: 1,
  };
  const save = vi.fn().mockRejectedValue(new ApiError(409, "conflict"));
  const compare = vi.spyOn(mastersApi, "previewConflicts").mockResolvedValue({
    context,
    current_revision: 2,
    current_draft_revision: 2,
    schema: syntheticDraft.schema,
    base_source: "client_supplied_reference",
    requested_rows: 1,
    returned_rows: 1,
    rows: [
      {
        row_id: "row",
        state: "present",
        cells: [
          {
            field_id: field.id,
            field_state: "active",
            base: "Referencia",
            current: "Remoto",
            proposed: "Propuesta",
          },
        ],
      },
    ],
  });
  render(
    <MasterGrid
      masterId="master"
      conflictContext={context}
      fields={syntheticDraft.schema.fields}
      rows={[{ id: "row", values: { [field.id]: "Referencia" } }]}
      readOnly={false}
      onSaveChanges={save}
    />,
  );
  await userEvent.dblClick(
    screen.getByRole("button", { name: `${field.label}, fila 1: Referencia` }),
  );
  fireEvent.change(
    screen.getByRole("textbox", { name: `Valor de ${field.label}` }),
    { target: { value: "Propuesta" } },
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Comparar con servidor" }),
  );
  await screen.findByText("Remoto");
  expect(compare.mock.calls[0][1].changes).toEqual([
    {
      row_id: "row",
      action: "update",
      cells: [
        { field_id: field.id, base: "Referencia", proposed: "Propuesta" },
      ],
    },
  ]);
  await userEvent.keyboard("{Escape}");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Comparar con servidor" }),
  );
  expect(
    screen.getByRole("button", { name: `${field.label}, fila 1: Propuesta` }),
  ).toBeTruthy();
  expect(save).toHaveBeenCalledTimes(1);
});
const item: Item = {
  master: { id: "master", name: "Maestra sintética" },
  period: "2026-10",
  context: { kind: "draft", draft_id: "draft", expected_revision: 1 },
  purpose: "data",
  target_url: "/masters/master/drafts/draft",
  job: {
    id: "job",
    kind: "export",
    status: "succeeded",
    progress: { completed: 1, total: 1, phase: "done" },
    created_at: "",
    updated_at: "",
    cancel_requested: false,
    error: null,
    result: {
      download_url: "/jobs/job/download",
      expires_at: "2099-01-01T00:00:00Z",
    },
  },
};
afterEach(() => {
  cleanup();
  api.clear();
  vi.restoreAllMocks();
});
it("consulta operaciones al volver sin encolar y valida el destino interno", async () => {
  const list = vi.spyOn(operationJobsApi, "list").mockResolvedValue({
    count: 1,
    next: null,
    previous: null,
    results: [item],
  });
  const create = vi.spyOn(operationJobsApi, "create");
  render(
    <MemoryRouter>
      <OwnOperationsPage me={syntheticMe} />
    </MemoryRouter>,
  );
  expect(
    (
      await screen.findByRole("link", { name: "Continuar en el documento" })
    ).getAttribute("href"),
  ).toBe(item.target_url);
  await userEvent.click(
    screen.getByRole("button", { name: "Actualizar operaciones" }),
  );
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  expect(create).not.toHaveBeenCalled();
  expect(
    operationTarget({
      ...item,
      target_url: "https://other.test/masters/master/drafts/draft",
    }),
  ).toBeUndefined();
  expect(
    operationTarget({ ...item, target_url: "/masters/other/drafts/draft" }),
  ).toBeUndefined();
});
it("reautoriza la descarga y rechaza URL privada externa o caducada", async () => {
  const get = vi.spyOn(operationJobsApi, "get").mockResolvedValue({
    job: {
      ...item.job,
      result: {
        download_url: "https://other.test/jobs/job/download",
        expires_at: "2099-01-01T00:00:00Z",
      },
    },
  });
  const download = vi.spyOn(api, "download").mockResolvedValue(new Blob());
  await expect(downloadOperationJob("job")).rejects.toMatchObject({
    status: 400,
  });
  get.mockResolvedValue({
    job: {
      ...item.job,
      result: {
        download_url: "/jobs/job/download",
        expires_at: "2000-01-01T00:00:00Z",
      },
    },
  });
  await expect(downloadOperationJob("job")).rejects.toMatchObject({
    status: 409,
  });
  get.mockRejectedValue(new ApiError(403, "permission_denied"));
  await expect(downloadOperationJob("job")).rejects.toMatchObject({
    status: 403,
  });
  expect(download).not.toHaveBeenCalled();
});
it("encola el informe en su endpoint específico y descarga sólo el resultado autorizado", async () => {
  const request = vi.spyOn(api, "request").mockResolvedValue({ job: item.job });
  vi.spyOn(api, "download").mockResolvedValue(new Blob(["xlsx"]));
  await exportImportDiagnostics("master", "draft", "import", 3, 7);
  expect(request).toHaveBeenCalledWith(
    "/masters/master/drafts/draft/imports/import/diagnostics/report-jobs",
    "POST",
    {
      request_id: expect.any(String),
      expected_revision: 3,
      expected_draft_revision: 7,
    },
    expect.any(AbortSignal),
  );
  expect(request).toHaveBeenCalledTimes(1);
});
it("rechaza contraste parcial y exceso UTF8 sin dividir ni guardar", async () => {
  const context = {
    kind: "draft" as const,
    draft_id: "draft",
    base_revision: 1,
  };
  const changes = [
    {
      row_id: "row",
      action: "update" as const,
      cells: [{ field_id: "field", base: null, proposed: "" }],
    },
  ];
  const request = vi.spyOn(api, "request").mockResolvedValue({
    context,
    requested_rows: 1,
    returned_rows: 0,
    rows: [],
  });
  await expect(
    mastersApi.previewConflicts("master", { context, changes }),
  ).rejects.toMatchObject({ status: 503 });
  request.mockClear();
  await expect(
    mastersApi.previewConflicts("master", {
      context,
      changes: changes.map((row) => ({
        ...row,
        cells: [{ ...row.cells[0], proposed: "á".repeat(1_100_000) }],
      })),
    }),
  ).rejects.toMatchObject({ status: 413 });
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValue({
    context,
    current_revision: 2,
    current_draft_revision: 2,
    schema: syntheticDraft.schema,
    base_source: "client_supplied_reference",
    requested_rows: 1,
    returned_rows: 1,
    rows: [
      {
        row_id: "row",
        state: "present",
        cells: [
          { ...changes[0].cells[0], current: "Otro", field_state: "active" },
        ],
      },
    ],
  });
  expect(
    (await mastersApi.previewConflicts("master", { context, changes })).rows[0]
      .cells[0],
  ).toMatchObject({ base: null, current: "Otro", proposed: "" });
});
it("observaciones navegan con posición global y conservan fila física separada", async () => {
  const observation: components["schemas"]["MasterImportObservation"] = {
    code: "blank_value",
    severity: "warning",
    row_id: "row-72",
    row_position: 72,
    source_row_number: 93,
    field_id: syntheticImport.schema.fields[0].id,
    column_number: 1,
  };
  const load = vi.spyOn(mastersApi, "importDiagnostics").mockResolvedValue({
    revision: syntheticImport.revision,
    draft_revision: syntheticImport.draft_revision,
    schema_id: syntheticImport.schema.id,
    count: 51,
    first_issue: observation,
    next: "?page=2",
    previous: null,
    results: [observation],
  });
  const jump = vi.fn();
  render(
    <MasterImportObservations
      masterId="master"
      draftId="draft"
      preview={syntheticImport}
      disabled={false}
      canExport={false}
      onJump={jump}
      onReport={vi.fn()}
    />,
  );
  await userEvent.click(
    screen.getByText("Observaciones completas por fila y columna"),
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Ir a la fila 72" }),
  );
  expect(jump).toHaveBeenCalledWith(observation);
  expect(screen.getByText("93")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: /Descargar informe/ }),
  ).toBeNull();
  expect(load.mock.calls[0].slice(3, 7)).toEqual([
    syntheticImport.revision,
    syntheticImport.draft_revision,
    1,
    "all",
  ]);
});

function BusyDialog({ allowed = true }: { allowed?: boolean }) {
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (open) opener.current?.blur();
  }, [open]);
  return (
    <main id="content">
      <h1>Documento disponible</h1>
      {allowed && (
        <>
          <button ref={opener} disabled={open} onClick={() => setOpen(true)}>
            Comparar con servidor
          </button>
          {open && (
            <MasterDialog
              title="Comparación"
              restoreFocus={opener}
              onClose={() => setOpen(false)}
            >
              <button>Acción del diálogo</button>
            </MasterDialog>
          )}
        </>
      )}
    </main>
  );
}
it("Escape restaura el opener explícito aunque se haya deshabilitado y perdido foco antes del efecto", async () => {
  render(<BusyDialog />);
  const opener = screen.getByRole("button", { name: "Comparar con servidor" });
  await userEvent.click(opener);
  expect(opener.matches(":disabled")).toBe(true);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Acción del diálogo" }),
  );
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});
it("la revocación que retira el opener conserva el fallback de foco", async () => {
  const rendered = render(<BusyDialog />);
  await userEvent.click(
    screen.getByRole("button", { name: "Comparar con servidor" }),
  );
  rendered.rerender(<BusyDialog allowed={false} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "Documento disponible" }),
  );
});
