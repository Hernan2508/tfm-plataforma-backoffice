// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api, ApiError } from "../../shared/api/accessClient";
import { SupervisorAssignmentEditor } from "./SupervisorAssignmentEditor";
import { accountsApi } from "./api";
import { organizationMe as me, organizationUser } from "./organizationFixtures";
const user = {
  ...organizationUser,
  area_memberships: [
    {
      area: { id: "area-a", code: "AREA-A", name: "Área sintética" },
      role: "operator" as const,
    },
  ],
};
const state = {
  user_id: user.id,
  scope_id: user.scope_id,
  revision: 7,
  area: { id: "area-a", code: "AREA-A", name: "Área sintética" },
  current_assignment: null,
  eligible_supervisors: [
    { id: "supervisor-a", display_name: "Supervisor sintético" },
  ],
  available_actions: ["assign_supervisor" as const],
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
function props() {
  return {
    me,
    user,
    onBusy: vi.fn(),
    onDirty: vi.fn(),
    onSaved: vi.fn().mockResolvedValue(undefined),
    onDenied: vi.fn(),
  };
}
it.each([false, true])(
  "asigna o retira con revisión CAS y confirmación sin conceder permisos: retirar=%s",
  async (remove) => {
    vi.spyOn(accountsApi, "teamAssignment").mockResolvedValue({
      ...state,
      current_assignment: remove
        ? {
            id: "assignment",
            area_id: "area-a",
            supervisor_id: "supervisor-a",
            member_id: user.id,
            started_at: "",
          }
        : null,
    });
    const update = vi
      .spyOn(accountsApi, "updateTeamAssignment")
      .mockResolvedValue({
        user_id: user.id,
        revision: 8,
        current_assignment: null,
      });
    const callbacks = props();
    render(<SupervisorAssignmentEditor {...callbacks} />);
    await screen.findByLabelText("Supervisor responsable del grupo");
    await userEvent.selectOptions(
      screen.getByLabelText("Supervisor responsable del grupo"),
      remove ? "" : "supervisor-a",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Guardar supervisor" }),
    );
    expect(update).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByRole("checkbox", { name: /Confirmo la asignación/ }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Guardar supervisor" }),
    );
    await waitFor(() => expect(callbacks.onSaved).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenCalledWith(user.id, {
      expected_revision: 7,
      supervisor_id: remove ? null : "supervisor-a",
    });
    expect(callbacks.onDirty).toHaveBeenLastCalledWith(false);
    expect(callbacks.onBusy).toHaveBeenLastCalledWith(false);
  },
);
it("no solicita asignación para ámbito team, propia cuenta ni archivo", () => {
  const read = vi.spyOn(accountsApi, "teamAssignment");
  const callbacks = props();
  const teamMe = {
    ...me,
    configuration: {
      ...me.configuration,
      contexts: me.configuration.contexts.map((context) => ({
        ...context,
        users_scope: "team" as const,
        role: "supervisor" as const,
      })),
    },
  };
  const { rerender } = render(
    <SupervisorAssignmentEditor {...callbacks} me={teamMe} />,
  );
  rerender(<SupervisorAssignmentEditor {...callbacks} user={me.user} />);
  rerender(
    <SupervisorAssignmentEditor
      {...callbacks}
      user={{ ...user, archived_at: "2026-10-16T10:00:00Z" }}
    />,
  );
  expect(read).not.toHaveBeenCalled();
  expect(
    screen.queryByLabelText("Supervisor responsable del grupo"),
  ).toBeNull();
});
it("conflicto bloquea repetición hasta consultar revisión nueva", async () => {
  const read = vi.spyOn(accountsApi, "teamAssignment").mockResolvedValue(state);
  const update = vi
    .spyOn(accountsApi, "updateTeamAssignment")
    .mockRejectedValue(new ApiError(409, "conflict"));
  render(<SupervisorAssignmentEditor {...props()} />);
  await screen.findByLabelText("Supervisor responsable del grupo");
  await userEvent.selectOptions(
    screen.getByLabelText("Supervisor responsable del grupo"),
    "supervisor-a",
  );
  await userEvent.click(screen.getByRole("checkbox"));
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar supervisor" }),
  );
  await screen.findByText(/El estado cambió o el resultado es incierto/);
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar supervisor" }),
  );
  expect(update).toHaveBeenCalledTimes(1);
  await userEvent.click(
    screen.getByRole("button", { name: "Actualizar asignación" }),
  );
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
});
it("descarta respuesta de asignación después de cambiar sesión", async () => {
  vi.spyOn(accountsApi, "teamAssignment").mockResolvedValue(state);
  let finish!: (
    value: Awaited<ReturnType<typeof accountsApi.updateTeamAssignment>>,
  ) => void;
  vi.spyOn(accountsApi, "updateTeamAssignment").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const callbacks = props();
  render(<SupervisorAssignmentEditor {...callbacks} />);
  await screen.findByLabelText("Supervisor responsable del grupo");
  await userEvent.click(screen.getByRole("checkbox"));
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar supervisor" }),
  );
  act(() => api.clear());
  await act(async () =>
    finish({ user_id: user.id, revision: 8, current_assignment: null }),
  );
  expect(callbacks.onSaved).not.toHaveBeenCalled();
});
