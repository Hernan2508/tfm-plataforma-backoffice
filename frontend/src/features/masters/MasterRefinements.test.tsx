// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api, ApiError } from "../../shared/api/accessClient";
import { MasterGrid } from "./MasterGrid";
import { MasterWorkflow } from "./MasterWorkflow";
import { MasterStructure } from "./MasterStructure";
import { MasterDraftImpact } from "./MasterDraftImpact";
import { MasterDiagnostics } from "./MasterDiagnostics";
import { mastersApi } from "./api";
import { syntheticDraft, masterId } from "./testFixtures";
import type { components } from "../../contract";
const impact: components["schemas"]["MasterDraftImpactPage"] = {
  master_id: masterId,
  draft_id: syntheticDraft.id,
  revision: syntheticDraft.revision,
  coverage: "registered_only",
  consumer_count: 1,
  dependency_count: 2,
  incompatible_count: 1,
  count: 2,
  next: "?page=2",
  previous: null,
  results: [
    {
      field_id: "code",
      field_label: "Código",
      consumer_code: "consumer-synthetic",
      compatible: true,
    },
  ],
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it.each([null, 0, 1])(
  "las etapas usan revisión validada %s sin conceder publicación",
  (validated_revision) => {
    render(
      <MasterWorkflow
        draft={{ ...syntheticDraft, validated_revision }}
        published={false}
        dirty={false}
      />,
    );
    expect(document.querySelector('[aria-current="step"]')?.textContent).toBe(
      validated_revision === syntheticDraft.revision
        ? "Revisar y publicar"
        : "Validar revisión",
    );
    expect(
      screen.queryByRole("button", { name: "Publicar versión" }),
    ).toBeNull();
    if (validated_revision === syntheticDraft.revision)
      expect(
        screen.getByText(/designación vigente como responsable/),
      ).toBeTruthy();
  },
);
it("diccionario desde cabecera conserva buffer y restaura foco; revisar junto a Guardar no guarda", async () => {
  const save = vi.fn();
  render(
    <MasterGrid
      fields={[
        {
          id: "code",
          label: "Código",
          source_name: "Codigo",
          is_key: true,
          retired: false,
          description: "Clave registrada",
          format_hint: "Texto original",
          example: "SINTETICO-001",
        },
        {
          id: "note",
          label: "Nota",
          source_name: "Nota",
          is_key: false,
          retired: false,
        },
      ]}
      rows={[{ id: "row", values: { code: "001", note: "Antes" } }]}
      readOnly={false}
      onSaveChanges={save}
    />,
  );
  await userEvent.dblClick(
    screen.getByRole("button", { name: "Nota, fila 1: Antes" }),
  );
  const editor = screen.getByRole("textbox");
  fireEvent.change(editor, { target: { value: "Después" } });
  fireEvent.keyDown(editor, { key: "Enter" });
  const trigger = screen.getByRole("button", { name: "Definición de Código" });
  await userEvent.click(trigger);
  const modal = screen.getByRole("dialog", { name: "Diccionario de columnas" });
  expect(within(modal).getByText("Clave registrada")).toBeTruthy();
  expect(within(modal).getByText("Sin descripción registrada")).toBeTruthy();
  expect(within(modal).getByText("SINTETICO-001")).toBeTruthy();
  await userEvent.keyboard("{Escape}");
  expect(document.activeElement).toBe(trigger);
  await userEvent.click(screen.getByText("Opciones de hoja"));
  await userEvent.click(
    screen.getByRole("button", { name: "Revisar cambios" }),
  );
  expect(await screen.findByRole("cell", { name: "Después" })).toBeTruthy();
  expect(screen.getByRole("cell", { name: "Antes" })).toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement?.textContent).toContain(
      "Revisar antes de guardar",
    ),
  );
  expect(save).not.toHaveBeenCalled();
});
it("impacto pagina en la misma revisión y descarta datos al cambiar revisión o recibir conflicto", async () => {
  let complete!: (value: typeof impact) => void;
  const request = vi
    .spyOn(mastersApi, "impact")
    .mockResolvedValueOnce(impact)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    )
    .mockRejectedValueOnce(new ApiError(409, "conflict"));
  const reload = vi.fn().mockResolvedValue(undefined);
  const view = render(
    <MasterDraftImpact
      masterId={masterId}
      draft={syntheticDraft}
      context="actor-a"
      disabled={false}
      onReload={reload}
    />,
  );
  await screen.findByText("consumer-synthetic");
  const table = screen.getByRole("table");
  await userEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  expect(screen.getByRole("table")).toBe(table);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  await act(async () =>
    complete({
      ...impact,
      previous: "?page=1",
      next: null,
      results: [
        { ...impact.results[0], field_label: "Nota", compatible: false },
      ],
    }),
  );
  await screen.findByText("Nota");
  view.rerender(
    <MasterDraftImpact
      masterId={masterId}
      draft={{ ...syntheticDraft, revision: 2 }}
      context="actor-a"
      disabled={false}
      onReload={reload}
    />,
  );
  expect(screen.queryByText("consumer-synthetic")).toBeNull();
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Actualizar borrador para consultar impacto",
    }),
  );
  expect(reload).toHaveBeenCalledOnce();
  expect(request).toHaveBeenLastCalledWith(
    masterId,
    syntheticDraft.id,
    2,
    1,
    expect.any(AbortSignal),
  );
});
it.each([403, 404])(
  "impacto descarta consumidores retenidos ante %s",
  async (status) => {
    vi.spyOn(mastersApi, "impact")
      .mockResolvedValueOnce(impact)
      .mockRejectedValueOnce(new ApiError(status, "not_found"))
      .mockImplementation(() => new Promise(() => {}));
    const view = render(
      <MasterDraftImpact
        masterId={masterId}
        draft={syntheticDraft}
        context="actor"
        disabled={false}
        onReload={vi.fn()}
      />,
    );
    await screen.findByText("consumer-synthetic");
    await userEvent.click(screen.getByRole("button", { name: "Siguiente" }));
    await screen.findByRole("alert");
    expect(screen.queryByText("consumer-synthetic")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    view.unmount();
    render(
      <MasterDraftImpact
        masterId={masterId}
        draft={syntheticDraft}
        context="actor"
        disabled={false}
        onReload={vi.fn()}
      />,
    );
    expect(screen.queryByText("consumer-synthetic")).toBeNull();
  },
);
it("edita definición de una clave con contraseña, conserva reglas y envía null sólo al retirar ayudas", async () => {
  vi.spyOn(mastersApi, "impact").mockResolvedValue({
    ...impact,
    count: 0,
    next: null,
    results: [],
    consumer_count: 0,
    dependency_count: 0,
    incompatible_count: 0,
  });
  const update = vi
    .spyOn(mastersApi, "updateField")
    .mockResolvedValue(syntheticDraft);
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
    "metadata",
  );
  const key = syntheticDraft.schema.fields.find((field) => field.is_key)!;
  await userEvent.selectOptions(
    screen.getByLabelText("Columna a modificar"),
    key.id,
  );
  await userEvent.type(
    screen.getByLabelText("Descripción registrada"),
    "Definición explícita",
  );
  await userEvent.type(
    screen.getByLabelText("Contraseña actual"),
    "synthetic-password-only",
  );
  await userEvent.click(
    screen.getByRole("checkbox", { name: /He revisado la columna afectada/ }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar cambio de columnas" }),
  );
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(masterId, syntheticDraft.id, key.id, {
      expected_revision: syntheticDraft.revision,
      current_password: "synthetic-password-only",
      description: "Definición explícita",
      format_hint: null,
      example: null,
    }),
  );
  expect(key.is_key).toBe(true);
  expect(
    (screen.getByLabelText("Contraseña actual") as HTMLInputElement).value,
  ).toBe("");
});
it("el informe distingue incidencias de filas y muestra sugerencias sin inferir reglas", () => {
  render(
    <MasterDiagnostics
      items={[
        {
          code: "duplicate_key",
          severity: "error",
          count: 12,
          row_ids: ["sample-row"],
          field_ids: ["field"],
        },
      ]}
    />,
  );
  expect(screen.getByText(/12 incidencias/)).toBeTruthy();
  expect(
    screen.getByText(/corrige la duplicidad antes de revalidar/),
  ).toBeTruthy();
  expect(screen.getByText(/pueden ser una muestra/)).toBeTruthy();
});
