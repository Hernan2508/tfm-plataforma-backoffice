// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AccountDetailPage } from "./features/accounts/AccountDetailPage";
import { accountsApi } from "./features/accounts/api";
import type { Me, User } from "./shared/api/accessClient";
import { createMemoryRouter, RouterProvider } from "react-router";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("conserva el aviso y recarga el nombre si PATCH termina pero refresh falla", async () => {
  const user: User = {
    id: "destino",
    scope_id: "a",
    display_name: "Anterior",
    email: "destino@tfm.test",
    status: "active",
    created_at: "",
    updated_at: "1",
  };
  const me = {
    user: { ...user, id: "actor" },
    capabilities: [
      { capability: "accounts.update", scope_id: "a", resource_id: null },
    ],
  } as Me;
  const updated = {
    ...user,
    first_name: "Nombre",
    last_name: "Sintético",
    display_name: "Nombre Sintético",
    updated_at: "2",
  };
  const read = vi
    .spyOn(accountsApi, "user")
    .mockResolvedValueOnce(user)
    .mockResolvedValue(updated);
  const patch = vi.spyOn(accountsApi, "updateUser").mockResolvedValue(updated);
  const router = createMemoryRouter([
    {
      path: "*",
      element: (
        <AccountDetailPage
          me={me}
          id={user.id}
          navigate={vi.fn()}
          refresh={vi.fn().mockRejectedValue(new Error("red"))}
          startEditing
        />
      ),
    },
  ]);
  render(<RouterProvider router={router} />);
  await screen.findByLabelText("Nombres");
  await userEvent.type(screen.getByLabelText("Nombres"), "Nombre");
  await userEvent.type(screen.getByLabelText("Apellidos"), "Sintético");
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  await screen.findByRole("heading", { name: "Nombre Sintético" });
  expect(screen.getByText(/Los cambios se guardaron, pero/)).toBeTruthy();
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  expect(patch).toHaveBeenCalledOnce();
});
