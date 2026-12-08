// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AccountReviewTools } from "./AccountReviewTools";
import { accountsApi } from "./api";
import { ApiError, type User } from "../../shared/api/accessClient";
import { organizationMe } from "./organizationFixtures";
const users: User[] = ["a", "b"].map((id) => ({
  id,
  display_name: `Persona ${id}`,
  email: `${id}@tfm.test`,
  scope_id: "scope-a",
  status: "active",
  created_at: "",
  updated_at: "",
}));
const me = {
  ...organizationMe,
  capabilities: [
    ...organizationMe.capabilities,
    {
      ...organizationMe.capabilities[0],
      capability: "accounts.sessions.revoke" as const,
    },
  ],
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("un cierre confirmado limpia la selección y entrega el resultado a la campana", async () => {
  vi.spyOn(accountsApi, "previewSessionsBatch").mockResolvedValue({
    action: "revoke_sessions",
    user_ids: ["a", "b"],
    token: "synthetic-success-token",
    expires_at: "2099-01-01T00:00:00Z",
    targets: users.map((user) => ({
      user_id: user.id,
      display_name: user.display_name,
      revision: 1,
      active_sessions: 1,
    })),
    requested: 2,
    sessions_to_revoke: 2,
  });
  vi.spyOn(accountsApi, "confirmSessionsBatch").mockResolvedValue({
    requested: 2,
    processed: 2,
    revoked_sessions: 2,
    results: users.map((user) => ({ user_id: user.id, revoked_sessions: 1 })),
  });
  const completed = vi.fn().mockResolvedValue(undefined);
  render(
    <AccountReviewTools
      me={me}
      users={users}
      busy={false}
      onCompleted={completed}
    />,
  );
  await select();
  await userEvent.click(
    screen.getByRole("button", { name: "Preparar cierre de sesiones" }),
  );
  const dialog = await screen.findByRole("dialog");
  await userEvent.click(within(dialog).getByRole("checkbox"));
  await userEvent.click(
    within(dialog).getByRole("button", {
      name: "Confirmar cierre de sesiones de usuarios",
    }),
  );
  await waitFor(() =>
    expect(completed).toHaveBeenCalledWith(
      "Cierre de sesiones completado: 2 usuarios, 2 sesiones.",
    ),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    screen.getByText("0 personas seleccionadas en esta página"),
  ).toBeTruthy();
});
async function select() {
  await userEvent.click(
    screen.getByText("Comparar usuarios y revisar cierre de sesiones"),
  );
  await userEvent.click(screen.getByRole("checkbox", { name: "Persona a" }));
  await userEvent.click(screen.getByRole("checkbox", { name: "Persona b" }));
}
it("compara dos usuarios en ámbito explícito sin copiar ni escribir permisos", async () => {
  const compare = vi.spyOn(accountsApi, "compareAccess").mockResolvedValue({
    scope_id: "scope-a",
    before: { id: "a", display_name: "Persona a", revision: 1 },
    after: { id: "b", display_name: "Persona b", revision: 2 },
    counts: { common: 0, added: 0, removed: 0 },
    common: [],
    added: [],
    removed: [],
  });
  const preview = vi.spyOn(accountsApi, "previewSessionsBatch");
  render(
    <AccountReviewTools
      me={me}
      users={[
        ...users,
        { ...users[0], id: me.user.id, display_name: "Mi cuenta" },
      ]}
      busy={false}
      onCompleted={vi.fn()}
    />,
  );
  await select();
  expect(screen.queryByRole("checkbox", { name: "Mi cuenta" })).toBeNull();
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Área para comparar permisos" }),
    "scope-a",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Comparar los dos usuarios" }),
  );
  await screen.findByText("Comunes · 0");
  expect(compare).toHaveBeenCalledWith("a", "b", "scope-a");
  expect(preview).not.toHaveBeenCalled();
});
it("confirma solo después del preview y descarta token ante 409 sin reintentar", async () => {
  const preview = vi
    .spyOn(accountsApi, "previewSessionsBatch")
    .mockResolvedValue({
      action: "revoke_sessions",
      user_ids: ["a", "b"],
      token: "synthetic-preview-token",
      expires_at: "2099-01-01T00:00:00Z",
      targets: users.map((user) => ({
        user_id: user.id,
        display_name: user.display_name,
        revision: 1,
        active_sessions: 1,
      })),
      requested: 2,
      sessions_to_revoke: 2,
    });
  const confirm = vi
    .spyOn(accountsApi, "confirmSessionsBatch")
    .mockRejectedValue(new ApiError(409, "conflict"));
  render(
    <AccountReviewTools
      me={me}
      users={users}
      busy={false}
      onCompleted={vi.fn()}
    />,
  );
  await select();
  await userEvent.click(
    screen.getByRole("button", { name: "Preparar cierre de sesiones" }),
  );
  const dialog = await screen.findByRole("dialog");
  expect(preview).toHaveBeenCalledWith({
    action: "revoke_sessions",
    user_ids: ["a", "b"],
  });
  expect(confirm).not.toHaveBeenCalled();
  expect(screen.queryByText("synthetic-preview-token")).toBeNull();
  await userEvent.click(within(dialog).getByRole("checkbox"));
  await userEvent.click(
    within(dialog).getByRole("button", {
      name: "Confirmar cierre de sesiones de usuarios",
    }),
  );
  await screen.findByRole("alert");
  expect(confirm).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(confirm).toHaveBeenCalledWith({
    action: "revoke_sessions",
    user_ids: ["a", "b"],
    token: "synthetic-preview-token",
    confirm: true,
  });
});
