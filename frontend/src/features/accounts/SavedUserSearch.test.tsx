// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AccountsPage } from "./AccountsPage";
import { organizationMe, organizationUser } from "./organizationFixtures";
import { accountsApi } from "./api";
import { cleanUserSearch } from "./savedUserSearch";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});
it("conserva criterios aplicados fuera del panel plegado y recupera búsqueda sin guardar resultados", async () => {
  const list = vi.spyOn(accountsApi, "users").mockResolvedValue({
    count: 1,
    next: null,
    previous: null,
    results: [organizationUser],
  });
  vi.spyOn(accountsApi, "summary").mockResolvedValue({
    total: 1,
    active: 1,
    pending: 0,
    inactive: 0,
  });
  render(
    <AccountsPage me={organizationMe} navigate={vi.fn()} refresh={vi.fn()} />,
  );
  await screen.findByRole("row", {
    name: new RegExp(organizationUser.display_name),
  });
  await userEvent.type(
    screen.getByRole("searchbox", { name: "Buscar nombre o correo" }),
    "consulta sintética",
  );
  await userEvent.click(screen.getByRole("button", { name: "Buscar" }));
  await screen.findByRole("button", {
    name: "Quitar búsqueda aplicada: consulta sintética",
  });
  await userEvent.click(screen.getByText("Filtros de usuarios"));
  expect(
    screen.queryByRole("searchbox", { name: "Buscar nombre o correo" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", {
      name: "Quitar búsqueda aplicada: consulta sintética",
    }),
  ).toBeTruthy();
  await userEvent.click(screen.getByText(/Búsquedas guardadas/));
  await userEvent.type(
    screen.getByRole("textbox", { name: "Nombre de búsqueda" }),
    "Mi consulta",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar búsqueda" }),
  );
  await userEvent.click(
    screen.getByRole("button", {
      name: "Quitar búsqueda aplicada: consulta sintética",
    }),
  );
  await waitFor(() =>
    expect(new URLSearchParams(list.mock.lastCall?.[0]).has("search")).toBe(
      false,
    ),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Recuperar Mi consulta" }),
  );
  await waitFor(() =>
    expect(new URLSearchParams(list.mock.lastCall?.[0]).get("search")).toBe(
      "consulta sintética",
    ),
  );
  expect(JSON.stringify(localStorage)).not.toContain(organizationUser.email);
});
it("sanea campos y rechaza ámbitos o valores fuera del permiso actual", () => {
  const value = {
    search: " x ",
    status: "active",
    scope: "scope-a",
    archived: "exclude",
    results: ["do not store"],
  };
  expect(cleanUserSearch(value, organizationMe)).toEqual({
    search: "x",
    status: "active",
    scope: "scope-a",
    archived: "exclude",
  });
  expect(
    cleanUserSearch({ ...value, scope: "foreign" }, organizationMe),
  ).toBeNull();
  expect(
    cleanUserSearch({ ...value, search: "x".repeat(151) }, organizationMe),
  ).toBeNull();
});
