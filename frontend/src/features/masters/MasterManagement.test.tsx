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
import { MemoryRouter, createMemoryRouter, RouterProvider } from "react-router";
import { api, ApiError } from "../../shared/api/accessClient";
import { MasterResponsibilityPanel } from "./MasterResponsibilityPanel";
import { MasterPage } from "./MasterPage";
import { MasterDraftDialog } from "./MasterDraftDialog";
import { MasterStructure } from "./MasterStructure";
import { mastersApi } from "./api";
import {
  syntheticMaster,
  syntheticMe,
  syntheticDraft,
  syntheticImport,
  syntheticSource,
  syntheticVersion,
  masterId,
  draftId,
  textId,
} from "./testFixtures";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it("abre responsables con candidatos de la propia maestra sin consultar directorio global", async () => {
  const me = {
    ...syntheticMe,
    capabilities: [
      ...syntheticMe.capabilities,
      {
        ...syntheticMe.capabilities[0],
        capability: "masters.delegate" as const,
      },
    ],
  };
  const loadMasters = vi.fn().mockResolvedValue({ results: [syntheticMaster] });
  vi.spyOn(mastersApi, "responsibilities").mockResolvedValue({
    master_id: masterId,
    revision: 3,
    assignments: [],
    available_actions: ["update"],
  });
  const candidates = vi
    .spyOn(mastersApi, "responsibilityCandidates")
    .mockResolvedValue({
      count: 1,
      next: null,
      previous: null,
      results: [
        {
          id: "candidate",
          display_name: "Candidato sintético",
          role: "viewer",
        },
      ],
    });
  const change = vi
    .spyOn(mastersApi, "updateResponsibilities")
    .mockResolvedValue({
      master_id: masterId,
      revision: 4,
      assignments: [],
      available_actions: ["update"],
    });
  const extra = vi
    .spyOn(api, "request")
    .mockRejectedValue(new Error("Solicitud fuera del flujo autorizado"));
  render(
    <MemoryRouter>
      <MasterResponsibilityPanel me={me} loadMasters={loadMasters} />
    </MemoryRouter>,
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Gestionar responsables" }),
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Agregar responsable" }),
  );
  await userEvent.click(
    screen.getByRole("combobox", { name: "Persona a designar" }),
  );
  await userEvent.click(
    await screen.findByRole("option", { name: /^Candidato sintético/ }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar nuevo responsable" }),
  );
  await screen.findByText(
    "Responsables actualizados. Las cuentas y sus permisos no se han modificado.",
  );
  expect(candidates.mock.calls[0].slice(0, 3)).toEqual([masterId, 1, ""]);
  expect(change).toHaveBeenCalledWith(masterId, {
    expected_revision: 3,
    add_user_ids: ["candidate"],
    remove_assignment_ids: [],
  });
  expect(extra).not.toHaveBeenCalled();
});
it("lista versiones desde periodos sin depender de otra consulta de fuentes", async () => {
  vi.spyOn(mastersApi, "get").mockResolvedValue({
    ...syntheticMaster,
    available_operations: ["masters.read"],
  });
  vi.spyOn(mastersApi, "periods").mockResolvedValue({
    results: [
      {
        year: 2026,
        periods: [
          {
            period: "2026-10",
            drafts: [],
            versions: [syntheticVersion],
            sources: [],
          },
        ],
      },
    ],
  });
  const sources = vi
    .spyOn(mastersApi, "sources")
    .mockRejectedValue(new ApiError(503, "service_unavailable"));
  render(
    <MemoryRouter>
      <MasterPage id={masterId} me={syntheticMe} />
    </MemoryRouter>,
  );
  await screen.findByRole("cell", { name: /Versión 1/ });
  expect(screen.getByRole("link", { name: "Ver" })).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Revisar importación" }),
  ).toBeNull();
  expect(sources).not.toHaveBeenCalled();
});

it("tras registrar un CSV cierra el diálogo y anuncia la fuente en la tabla actualizada", async () => {
  const source = { ...syntheticSource, status: "available" as const };
  vi.spyOn(mastersApi, "get").mockResolvedValue(syntheticMaster);
  const periods = vi
    .spyOn(mastersApi, "periods")
    .mockResolvedValueOnce({ results: [] })
    .mockResolvedValue({
      results: [
        {
          year: 2026,
          periods: [
            {
              period: source.period,
              drafts: [],
              versions: [],
              sources: [source],
            },
          ],
        },
      ],
    });
  vi.spyOn(mastersApi, "registerCsvSource").mockResolvedValue({
    status: "registered",
    master_revision: syntheticMaster.revision + 1,
    source,
    summary: {
      row_count: source.row_count,
      error_count: 0,
      warning_count: 0,
      is_valid: true,
    },
    observation_summary: {
      affected_record_count: 0,
      error_record_count: 0,
      error_type_count: 0,
      warning_record_count: 0,
      warning_type_count: 0,
      groups: [],
      key_whitespace: {
        record_count: 1,
        cell_count: 1,
        row_numbers: [2],
        fields: ["Quiebre"],
      },
    },
  });
  render(
    <MemoryRouter>
      <MasterPage id={masterId} me={syntheticMe} />
    </MemoryRouter>,
  );
  const trigger = await screen.findByRole("button", { name: "Importar CSV" });
  await waitFor(() => expect(trigger.matches(":disabled")).toBe(false));
  await userEvent.click(trigger);
  const input = screen.getByLabelText("Archivo CSV");
  await userEvent.upload(input, new File(["Codigo\n001"], source.name));
  fireEvent.submit(input.closest("form")!);
  expect(
    await screen.findByText(
      /Fuente registrada\. original-sintetico\.csv · Octubre 2026/,
    ),
  ).toBeTruthy();
  expect(screen.getByText(/campos clave al comparar 1 registro/)).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "Importar CSV" })).toBeNull();
  expect(await screen.findByRole("cell", { name: source.name })).toBeTruthy();
  expect(periods).toHaveBeenCalledTimes(2);
});
it("si crear importación falla reutiliza el borrador creado", async () => {
  const source = {
    id: "source-a",
    master_id: masterId,
    name: "fuente-sintetica.csv",
    period: "2026-10",
    original_period: "202610",
    sha256: "a".repeat(64),
    format: "csv" as const,
    status: "blocked" as const,
    row_count: 2,
    period_override: null,
    schema_id: syntheticDraft.schema_id,
    diagnostics: syntheticImport.diagnostics,
    registered_by: null,
    registered_at: null,
  };
  vi.spyOn(mastersApi, "get").mockResolvedValue(syntheticMaster);
  vi.spyOn(mastersApi, "periods").mockResolvedValue({
    results: [
      {
        year: 2026,
        periods: [
          { period: "2026-10", drafts: [], versions: [], sources: [source] },
        ],
      },
    ],
  });
  vi.spyOn(mastersApi, "sources").mockResolvedValue({
    results: [
      { year: 2026, periods: [{ period: "2026-10", sources: [source] }] },
    ],
  });
  const create = vi
    .spyOn(mastersApi, "createDraft")
    .mockResolvedValue(syntheticDraft);
  const preview = vi
    .spyOn(mastersApi, "createImport")
    .mockRejectedValueOnce(new ApiError(503, "service_unavailable"))
    .mockResolvedValue(syntheticImport);
  const router = createMemoryRouter(
    [
      {
        path: "/masters/:id",
        element: <MasterPage id={masterId} me={syntheticMe} />,
      },
      {
        path: "/masters/:id/drafts/:draft/imports/:preview",
        element: <h1>Previsualización</h1>,
      },
    ],
    { initialEntries: [`/masters/${masterId}`] },
  );
  render(<RouterProvider router={router} />);
  await userEvent.click(await screen.findByRole("button", { name: "Editar" }));
  await userEvent.click(
    screen.getByRole("button", { name: "Preparar edición de fuente" }),
  );
  await screen.findByRole("heading", {
    name: "Borrador creado; datos pendientes de previsualizar",
  });
  await userEvent.click(
    screen.getByRole("button", {
      name: "Reintentar previsualización",
    }),
  );
  await screen.findByRole("heading", { name: "Previsualización" });
  expect(create).toHaveBeenCalledOnce();
  expect(create.mock.calls[0][1]).toMatchObject({
    source_id: source.id,
    period: source.period,
  });
  expect(preview).toHaveBeenCalledTimes(2);
  expect(preview.mock.calls[1].slice(0, 2)).toEqual([masterId, draftId]);
});
it("retira columna no clave con contraseña y conserva histórico sin exponerla en estado", async () => {
  const update = vi
    .spyOn(mastersApi, "updateField")
    .mockRejectedValue(new ApiError(409, "conflict"));
  render(
    <MasterStructure
      masterId={masterId}
      draft={syntheticDraft}
      disabled={false}
      onChange={async (work) => {
        await work();
      }}
    />,
  );
  await userEvent.click(screen.getByText("Cambiar estructura de columnas"));
  await userEvent.selectOptions(
    screen.getByLabelText("Cambio de estructura"),
    "retire",
  );
  expect(screen.queryByRole("option", { name: "Código" })).toBeNull();
  expect(screen.queryByRole("option", { name: "Periodo" })).toBeNull();
  await userEvent.type(
    screen.getByLabelText("Contraseña actual"),
    "clave-exclusiva-del-test",
  );
  await userEvent.click(
    screen.getByRole("checkbox", { name: /He revisado la columna afectada/ }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar cambio de columnas" }),
  );
  await waitFor(() =>
    expect(
      (screen.getByLabelText("Contraseña actual") as HTMLInputElement).value,
    ).toBe(""),
  );
  expect(update).toHaveBeenCalledWith(masterId, draftId, textId, {
    expected_revision: 1,
    current_password: "clave-exclusiva-del-test",
    retired: true,
  });
  expect(
    syntheticDraft.schema.fields.find((field) => field.id === textId)?.retired,
  ).toBe(false);
});
it("crear revisión exige confirmación y envía base_version_id sin sobrescribir la versión", async () => {
  const create = vi
    .spyOn(mastersApi, "createDraft")
    .mockResolvedValue(syntheticDraft);
  const update = vi.spyOn(mastersApi, "updateRow");
  const created = vi.fn();
  const router = createMemoryRouter([
    {
      path: "/",
      element: (
        <MasterDraftDialog
          master={syntheticMaster}
          context="revision-synthetic"
          baseVersion={syntheticVersion}
          onClose={vi.fn()}
          onCreated={created}
        />
      ),
    },
    {
      path: `/masters/${masterId}/drafts/${draftId}`,
      element: <h1>Editor de revisión nueva</h1>,
    },
  ]);
  render(<RouterProvider router={router} />);
  await userEvent.click(screen.getByRole("button", { name: "Crear borrador" }));
  expect(create).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("checkbox", {
      name: /Confirmo crear una revisión independiente/,
    }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Crear borrador" }));
  await screen.findByRole("heading", { name: "Editor de revisión nueva" });
  expect(create).toHaveBeenCalledWith(
    masterId,
    expect.objectContaining({
      expected_revision: syntheticMaster.revision,
      base_version_id: syntheticVersion.id,
    }),
  );
  expect(update).not.toHaveBeenCalled();
  expect(created).toHaveBeenCalledTimes(1);
});
