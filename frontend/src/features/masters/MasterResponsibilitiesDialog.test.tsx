// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  within,
  waitFor,
  fireEvent,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { ApiError, api } from "../../shared/api/accessClient";
import { MasterResponsibilitiesDialog } from "./MasterResponsibilitiesDialog";
import { mastersApi } from "./api";
import type { Responsibilities } from "./model";
import { masterId, syntheticMaster, syntheticMe } from "./testFixtures";
import { MasterPage } from "./MasterPage";
const initial: Responsibilities = {
  master_id: masterId,
  revision: 5,
  available_actions: ["update"],
  assignments: [
    {
      id: "assignment-a",
      role: null,
      responsible: { id: "person-a", display_name: "Persona A" },
      assigned_at: null,
      assigned_by: null,
      ended_at: null,
      ended_by: null,
    },
    {
      id: "assignment-b",
      role: "supervisor",
      responsible: { id: "person-b", display_name: "Persona B" },
      assigned_at: "2026-10-16T15:00:00Z",
      assigned_by: { id: "actor", display_name: "Jefatura sintética" },
      ended_at: null,
      ended_by: null,
    },
  ],
};
beforeEach(() => {
  vi.spyOn(mastersApi, "responsibilities").mockResolvedValue(initial);
  vi.spyOn(mastersApi, "responsibilityCandidates").mockResolvedValue({
    count: 1,
    next: null,
    previous: null,
    results: [{ id: "candidate", display_name: "Persona C", role: "operator" }],
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
function modal() {
  render(
    <MemoryRouter>
      <MasterResponsibilitiesDialog
        masterId={masterId}
        name="Maestra sintética"
        context="responsibilities-synthetic"
        onClose={vi.fn()}
      />
    </MemoryRouter>,
  );
}
it("Agregar abre modal propio y Escape cierra selector antes de la operación; cancelar restaura foco", async () => {
  const update = vi.spyOn(mastersApi, "updateResponsibilities");
  modal();
  const trigger = await screen.findByRole("button", {
    name: "Agregar responsable",
  });
  await userEvent.click(trigger);
  const operation = screen.getByRole("dialog", { name: "Agregar responsable" });
  const combo = within(operation).getByRole("combobox", {
    name: "Persona a designar",
  });
  await userEvent.click(combo);
  await screen.findByRole("option", { name: /^Persona C/ });
  await userEvent.keyboard("{Escape}");
  expect(operation.isConnected).toBe(true);
  expect(combo.getAttribute("aria-expanded")).toBe("false");
  await userEvent.click(
    within(operation).getByRole("button", { name: "Cancelar operación" }),
  );
  expect(
    screen.queryByRole("dialog", { name: "Agregar responsable" }),
  ).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(update).not.toHaveBeenCalled();
});
it.each([false, true])(
  "Escape devuelve foco al mismo botón al cerrar; cambios=%s",
  async (change) => {
    let finish!: (value: typeof syntheticMaster) => void;
    const refreshed = new Promise<typeof syntheticMaster>((resolve) => {
      finish = resolve;
    });
    const get = vi
      .spyOn(mastersApi, "get")
      .mockResolvedValueOnce(syntheticMaster)
      .mockReturnValueOnce(refreshed);
    vi.spyOn(mastersApi, "periods").mockResolvedValue({ results: [] });
    vi.spyOn(mastersApi, "updateResponsibilities").mockResolvedValue({
      ...initial,
      revision: 6,
    });
    render(
      <MemoryRouter>
        <MasterPage id={masterId} me={syntheticMe} />
      </MemoryRouter>,
    );
    const trigger = await screen.findByRole("button", {
      name: "Gestionar responsables",
    });
    await userEvent.click(trigger);
    await screen.findByRole("button", { name: "Agregar responsable" });
    if (change) {
      await userEvent.click(
        screen.getByRole("button", { name: "Agregar responsable" }),
      );
      await userEvent.click(
        screen.getByRole("combobox", { name: "Persona a designar" }),
      );
      await userEvent.click(
        await screen.findByRole("option", { name: /^Persona C/ }),
      );
      await userEvent.click(
        screen.getByRole("button", { name: "Confirmar nuevo responsable" }),
      );
      await screen.findByText(/Responsables actualizados/);
    }
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(trigger);
    expect(trigger.isConnected).toBe(true);
    expect(get).toHaveBeenCalledTimes(change ? 2 : 1);
    if (change) {
      finish({
        ...syntheticMaster,
        responsibles: initial.assignments.map((item) => item.responsible),
      });
      await screen.findByText("Responsables · 2");
      expect(document.activeElement).toBe(trigger);
      expect(
        screen.getByRole("button", { name: "Gestionar responsables" }),
      ).toBe(trigger);
    }
  },
);
it("consulta plural sin permiso de gestión no carga candidatos ni inventa correo o fechas", async () => {
  vi.mocked(mastersApi.responsibilities).mockResolvedValue({
    ...initial,
    available_actions: [],
  });
  const update = vi.spyOn(mastersApi, "updateResponsibilities");
  modal();
  await screen.findByText("Responsables · 2");
  expect(screen.getByText("Persona A")).toBeTruthy();
  expect(screen.getByText("Persona B")).toBeTruthy();
  expect(screen.getByText("Sin rol asignado")).toBeTruthy();
  expect(screen.getByText("Supervisor")).toBeTruthy();
  expect(screen.getByText("Fecha no registrada")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Agregar responsable" }),
  ).toBeNull();
  expect(document.body.textContent).not.toContain("@");
  expect(mastersApi.responsibilityCandidates).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
});
it("muestra el correo autorizado debajo del responsable sin consultar cuentas adicionales", async () => {
  vi.mocked(mastersApi.responsibilities).mockResolvedValue({
    ...initial,
    assignments: initial.assignments.map((assignment, index) => ({
      ...assignment,
      responsible_email: index === 0 ? "persona.a@example.test" : null,
    })),
  });
  modal();
  const email = await screen.findByText("persona.a@example.test");
  const cell = email.closest("td")!;
  expect(within(cell).getByText("Persona A")).toBeTruthy();
  expect(document.querySelectorAll(".master-responsible-email")).toHaveLength(
    1,
  );
  expect(mastersApi.responsibilityCandidates).not.toHaveBeenCalled();
});
it("reemplazo envía alta y baja juntas con CAS y conserva los otros responsables", async () => {
  const update = vi
    .spyOn(mastersApi, "updateResponsibilities")
    .mockResolvedValue({
      ...initial,
      revision: 6,
      assignments: [
        initial.assignments[1],
        {
          ...initial.assignments[0],
          id: "assignment-c",
          responsible: { id: "candidate", display_name: "Persona C" },
        },
      ],
    });
  const otherRequest = vi
    .spyOn(api, "request")
    .mockRejectedValue(
      new Error("No se permite directorio global ni modificaciones de cuentas"),
    );
  modal();
  await screen.findByText("Responsables · 2");
  await userEvent.click(
    screen.getByRole("button", { name: "Cambiar persona: Persona A" }),
  );
  await userEvent.click(
    screen.getByRole("combobox", { name: "Persona a designar" }),
  );
  await userEvent.click(
    await screen.findByRole("option", { name: /^Persona C/ }),
  );
  expect(screen.queryByRole("checkbox")).toBeNull();
  const operation = screen.getByRole("dialog", {
    name: "Cambiar persona designada",
  });
  const summary = within(operation).getByRole("region", {
    name: "Resumen de la operación",
  });
  expect(summary.textContent).toContain("Maestra sintética");
  expect(summary.textContent).toContain("Persona A");
  expect(summary.textContent).toContain("Persona C · Operador");
  expect(
    within(operation)
      .getByRole("button", { name: "Confirmar cambio de persona" })
      .closest(".modal-footer"),
  ).toBeTruthy();
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar cambio de persona" }),
  );
  await screen.findByText(/Responsables actualizados/);
  expect(update).toHaveBeenCalledWith(masterId, {
    expected_revision: 5,
    add_user_ids: ["candidate"],
    remove_assignment_ids: ["assignment-a"],
  });
  expect(screen.getByText("Persona B")).toBeTruthy();
  expect(screen.getByText("Persona C")).toBeTruthy();
  expect(screen.queryByText("Persona A")).toBeNull();
  expect(otherRequest).not.toHaveBeenCalled();
});
it("retirar designación usa su ID, no elimina usuario y mantiene la otra designación", async () => {
  const update = vi
    .spyOn(mastersApi, "updateResponsibilities")
    .mockResolvedValue({
      ...initial,
      revision: 6,
      assignments: [initial.assignments[1]],
    });
  modal();
  await screen.findByText("Responsables · 2");
  await userEvent.click(
    screen.getByRole("button", { name: "Retirar designación de Persona A" }),
  );
  expect(
    screen.getByText(/Se retirará únicamente esta designación/),
  ).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar retirada de designación" }),
  );
  await screen.findByText("Responsables · 1");
  expect(update).toHaveBeenCalledWith(masterId, {
    expected_revision: 5,
    add_user_ids: [],
    remove_assignment_ids: ["assignment-a"],
  });
  expect(mastersApi.responsibilityCandidates).not.toHaveBeenCalled();
  expect(screen.getByText("Persona B")).toBeTruthy();
});
it.each([
  new ApiError(409, "conflict"),
  new ApiError(503, "service_unavailable"),
  new TypeError("Resultado de red incierto"),
])(
  "conflicto o resultado incierto exige lectura fresca antes de repetir",
  async (error) => {
    const update = vi
      .spyOn(mastersApi, "updateResponsibilities")
      .mockRejectedValue(error);
    modal();
    await screen.findByText("Responsables · 2");
    await userEvent.click(
      screen.getByRole("button", { name: "Retirar designación de Persona A" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Confirmar retirada de designación" }),
    );
    await screen.findByText(
      /No repitas esta operación sin actualizar la lista/,
    );
    expect(
      screen
        .getByRole("button", { name: "Confirmar retirada de designación" })
        .matches(":disabled"),
    ).toBe(true);
    expect(update).toHaveBeenCalledTimes(1);
    await userEvent.click(
      within(
        screen.getByRole("dialog", { name: "Retirar designación" }),
      ).getByRole("button", { name: "Actualizar responsables" }),
    );
    await waitFor(() =>
      expect(mastersApi.responsibilities).toHaveBeenCalledTimes(2),
    );
    expect(
      screen.queryByRole("button", {
        name: "Confirmar retirada de designación",
      }),
    ).toBeNull();
  },
);
it("denegación al mutar oculta los nombres y las operaciones del modal", async () => {
  vi.spyOn(mastersApi, "updateResponsibilities").mockRejectedValue(
    new ApiError(403, "permission_denied"),
  );
  modal();
  await screen.findByText("Responsables · 2");
  await userEvent.click(
    screen.getByRole("button", { name: "Retirar designación de Persona A" }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar retirada de designación" }),
  );
  const dialog = screen.getByRole("dialog");
  await within(dialog).findByRole("alert");
  expect(within(dialog).queryByText("Persona A")).toBeNull();
  expect(
    within(dialog).queryByRole("button", { name: "Agregar responsable" }),
  ).toBeNull();
});
