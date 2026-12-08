// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AccountsPage } from "./AccountsPage";
import { accountsApi } from "./api";
import { organizationMe, organizationManagement } from "./organizationFixtures";
import type { Me, User } from "../../shared/api/accessClient";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("muestra totales del servidor y filtra estado sin reducirlos a la página", async () => {
  const user: User = {
    id: "actor",
    display_name: "Persona sintética",
    email: "actor@tfm.test",
    scope_id: "a",
    status: "active",
    created_at: "",
    updated_at: "",
  };
  const me = {
    user,
    capabilities: [
      { capability: "accounts.read", scope_id: "a", resource_id: null },
    ],
  } as Me;
  const users = vi
    .spyOn(accountsApi, "users")
    .mockImplementation(async (query) => ({
      count: query?.includes("status=active") ? 100 : 120,
      next: "?page=2",
      previous: null,
      results: [user],
    }));
  const summary = vi
    .spyOn(accountsApi, "summary")
    .mockResolvedValue({ total: 120, active: 100, pending: 20, inactive: 0 });
  render(<AccountsPage me={me} navigate={vi.fn()} refresh={vi.fn()} />);
  await screen.findByRole("button", { name: /Todos: 120/ });
  await userEvent.click(screen.getByRole("button", { name: /Activos: 100/ }));
  await waitFor(() => expect(users).toHaveBeenCalledTimes(2));
  expect(users.mock.calls[1][0]).toContain("status=active");
  expect(
    (
      screen.getByRole("combobox", {
        name: "Estado",
      }) as HTMLSelectElement
    ).value,
  ).toBe("active");
  await userEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  await waitFor(() => expect(users).toHaveBeenCalledTimes(3));
  expect(summary).toHaveBeenCalledOnce();
  expect(summary.mock.calls[0][0]).not.toContain("status");
  expect(screen.getByRole("button", { name: /Todos: 120/ })).toBeTruthy();
});
it("invita con nombres y apellidos y no envía un nombre visible independiente", async () => {
  const user: User = {
    id: "actor",
    display_name: "Persona sintética",
    email: "actor@tfm.test",
    scope_id: "a",
    status: "active",
    created_at: "",
    updated_at: "",
  };
  const me = {
    ...organizationMe,
    user,
    configuration: {
      ...organizationMe.configuration,
      contexts: organizationMe.configuration.contexts.map((context) => ({
        ...context,
        scope_id: "a",
      })),
    },
    capabilities: [
      { capability: "accounts.create", scope_id: "a", resource_id: null },
    ],
  } as Me;
  vi.spyOn(accountsApi, "invitationOptions").mockResolvedValue({
    areas: organizationManagement.manageable_areas,
    role_templates: organizationManagement.role_templates,
  });
  const create = vi.spyOn(accountsApi, "createUser").mockResolvedValue({
    ...user,
    id: "nueva",
    first_name: "Ana",
    last_name: "Ruiz",
    display_name: "Ana Ruiz",
  });
  render(<AccountsPage me={me} navigate={vi.fn()} refresh={vi.fn()} />);
  await userEvent.click(screen.getByText("Invitar usuario"));
  await userEvent.type(screen.getByLabelText("Nombres"), " Ana ");
  await userEvent.type(screen.getByLabelText("Apellidos"), " Ruiz ");
  await userEvent.type(
    screen.getByLabelText("Correo electrónico"),
    "ana@tfm.test",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Enviar invitación" }),
  );
  await userEvent.selectOptions(
    screen.getByLabelText("Rol en AREA-A"),
    "viewer",
  );
  await userEvent.click(
    screen.getByLabelText(
      "He revisado las áreas, los roles y los permisos seleccionados.",
    ),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Enviar invitación" }),
  );
  expect(create).toHaveBeenCalledWith({
    first_name: "Ana",
    last_name: "Ruiz",
    email: "ana@tfm.test",
    area_assignments: [{ area_id: "area-a", role: "viewer", permissions: [] }],
  });
});
it("filtra archivados en lista y resumen sin mezclar el estado con los totales", async () => {
  const me = {
    user: { id: "archive-reader", scope_id: "a" },
    capabilities: [
      { capability: "accounts.read", scope_id: "a", resource_id: null },
    ],
  } as Me;
  const users = vi
    .spyOn(accountsApi, "users")
    .mockResolvedValue({ count: 0, next: null, previous: null, results: [] });
  const summary = vi
    .spyOn(accountsApi, "summary")
    .mockResolvedValue({ total: 0, active: 0, pending: 0, inactive: 0 });
  render(<AccountsPage me={me} navigate={vi.fn()} refresh={vi.fn()} />);
  await screen.findByRole("button", { name: /Todos: 0/ });
  await userEvent.selectOptions(
    screen.getByLabelText("Mostrar usuarios"),
    "only",
  );
  await waitFor(() =>
    expect(users.mock.calls.at(-1)?.[0]).toContain("archived=only"),
  );
  await waitFor(() =>
    expect(summary.mock.calls.at(-1)?.[0]).toContain("archived=only"),
  );
  expect(summary.mock.calls.at(-1)?.[0]).not.toContain("status");
});
