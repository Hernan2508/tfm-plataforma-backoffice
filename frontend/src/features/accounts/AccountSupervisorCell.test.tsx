// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AccountSupervisorCell } from "./AccountSupervisorCell";
import { accountsApi } from "./api";
import { api, ApiError } from "../../shared/api/accessClient";
const assignment = {
  user_id: "target",
  revision: 1,
  scope_id: "scope-a",
  area: { id: "area-a", code: "A", name: "Área sintética" },
  current_assignment: {
    id: "assignment",
    area_id: "area-a",
    supervisor_id: "supervisor",
    member_id: "target",
    started_at: "2026-10-18T10:00:00Z",
  },
  eligible_supervisors: [
    { id: "supervisor", display_name: "Supervisor registrado" },
  ],
  available_actions: [],
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it("consulta solo al abrir, conserva el botón en la fila y cierra con Escape restaurando foco", async () => {
  const request = vi
    .spyOn(accountsApi, "teamAssignment")
    .mockResolvedValue(assignment);
  render(
    <AccountSupervisorCell
      id="target"
      context="current"
      name="Persona sintética"
    />,
  );
  const trigger = screen.getByRole("button", {
    name: "Consultar equipo y supervisor de Persona sintética",
  });
  expect(request).not.toHaveBeenCalled();
  await userEvent.click(trigger);
  const dialog = screen.getByRole("dialog", {
    name: "Equipo y supervisor de Persona sintética",
  });
  await within(dialog).findByText("Supervisor registrado");
  expect(trigger.isConnected).toBe(true);
  expect(within(dialog).getByText("Área sintética")).toBeTruthy();
  expect(
    within(dialog).getByText("Fecha de asignación · hora de Lima"),
  ).toBeTruthy();
  expect(request).toHaveBeenCalledExactlyOnceWith(
    "target",
    expect.any(AbortSignal),
  );
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});
it.each([401, 403])(
  "una respuesta %s al reabrir no reutiliza la asignación anterior",
  async (status) => {
    vi.spyOn(accountsApi, "teamAssignment")
      .mockResolvedValueOnce(assignment)
      .mockRejectedValueOnce(new ApiError(status, "permission_denied"));
    render(
      <AccountSupervisorCell
        id="target"
        context="current"
        name="Persona sintética"
      />,
    );
    const trigger = screen.getByRole("button", {
      name: /Consultar equipo y supervisor/,
    });
    await userEvent.click(trigger);
    await screen.findByText("Supervisor registrado");
    await userEvent.click(screen.getByRole("button", { name: "Cerrar" }));
    await userEvent.click(trigger);
    await screen.findByRole("alert");
    expect(screen.queryByText("Supervisor registrado")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Reintentar consulta" }),
    ).toBeNull();
  },
);
it("permite reintentar un fallo recuperable y presenta sin asignación sin inventar fecha ni rol", async () => {
  vi.spyOn(accountsApi, "teamAssignment")
    .mockRejectedValueOnce(new ApiError(503, "service_unavailable"))
    .mockResolvedValueOnce({
      ...assignment,
      current_assignment: null,
      eligible_supervisors: [],
    });
  render(
    <AccountSupervisorCell
      id="target"
      context="current"
      name="Persona sintética"
    />,
  );
  const trigger = screen.getByRole("button", {
    name: /Consultar equipo y supervisor/,
  });
  await userEvent.click(trigger);
  await userEvent.click(
    await screen.findByRole("button", { name: "Reintentar consulta" }),
  );
  await screen.findByText("Sin supervisor asignado");
  expect(screen.queryByText(/Fecha de asignación/)).toBeNull();
  expect(screen.queryByText("Rol")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Cerrar" }));
  expect(document.activeElement).toBe(trigger);
});
it("cambio de contexto o persona cierra y descarta respuestas pendientes sin reabrir al restaurar contexto", async () => {
  let complete!: (value: typeof assignment) => void;
  const request = vi
    .spyOn(accountsApi, "teamAssignment")
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    )
    .mockResolvedValue({
      ...assignment,
      user_id: "another",
      current_assignment: null,
      eligible_supervisors: [],
    });
  const view = render(
    <AccountSupervisorCell
      id="target"
      context="first"
      name="Persona anterior"
    />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: /Consultar equipo y supervisor/ }),
  );
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
  view.rerender(
    <AccountSupervisorCell id="another" context="second" name="Otra persona" />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => complete(assignment));
  expect(screen.queryByText("Supervisor registrado")).toBeNull();
  view.rerender(
    <AccountSupervisorCell
      id="target"
      context="first"
      name="Persona anterior"
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(request).toHaveBeenCalledOnce();
});
