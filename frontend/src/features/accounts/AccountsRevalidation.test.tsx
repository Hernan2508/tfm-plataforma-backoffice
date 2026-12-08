// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AccountsPage } from "./AccountsPage";
import { accountsApi } from "./api";
import type { Me, Page, User } from "../../shared/api/accessClient";
import type { UsersSummary } from "./model";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("distingue búsqueda draft de aplicada y quitar chip limpia ambas, conserva otros filtros y vuelve a página uno", async () => {
  const user: User = {
    id: "target",
    display_name: "Persona sintética",
    email: "persona@tfm.test",
    scope_id: "a",
    status: "inactive",
    created_at: "",
    updated_at: "",
  };
  const me = {
    user: { ...user, id: "actor" },
    capabilities: [
      { capability: "accounts.read", scope_id: "a", resource_id: null },
    ],
  } as Me;
  const users = vi.spyOn(accountsApi, "users").mockResolvedValue({
    count: 100,
    next: "?page=2",
    previous: null,
    results: [user],
  });
  vi.spyOn(accountsApi, "summary").mockResolvedValue({
    total: 100,
    active: 0,
    inactive: 100,
    pending: 0,
  });
  render(<AccountsPage me={me} refresh={vi.fn()} navigate={vi.fn()} />);
  await screen.findByText(user.display_name);
  await userEvent.type(
    screen.getByLabelText("Buscar nombre o correo"),
    "persona",
  );
  expect(
    screen.queryByRole("button", { name: "Quitar búsqueda aplicada: persona" }),
  ).toBeNull();
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Estado" }),
    "inactive",
  );
  await userEvent.selectOptions(
    screen.getByLabelText("Mostrar usuarios"),
    "all",
  );
  await userEvent.click(screen.getByRole("button", { name: "Buscar" }));
  await screen.findByRole("button", {
    name: "Quitar búsqueda aplicada: persona",
  });
  await userEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  await screen.findByText(/Página 2/);
  const input = screen.getByLabelText(
    "Buscar nombre o correo",
  ) as HTMLInputElement;
  await userEvent.clear(input);
  await userEvent.type(input, "sin aplicar");
  expect(screen.getByText(/Búsqueda modificada sin aplicar/)).toBeTruthy();
  await userEvent.click(
    screen.getByRole("button", { name: "Quitar búsqueda aplicada: persona" }),
  );
  await screen.findByText(/Página 1/);
  expect(input.value).toBe("");
  const query = new URLSearchParams(users.mock.calls.at(-1)![0]);
  expect(query.get("search")).toBeNull();
  expect(query.get("status")).toBe("inactive");
  expect(query.get("archived")).toBe("all");
  await userEvent.click(
    screen.getByRole("button", { name: "Limpiar filtros" }),
  );
  expect(
    (
      screen.getByRole("combobox", {
        name: "Estado",
      }) as HTMLSelectElement
    ).value,
  ).toBe("");
  expect(
    (screen.getByLabelText("Mostrar usuarios") as HTMLSelectElement).value,
  ).toBe("exclude");
});
it("no desmonta cifras/filas mientras revalida dentro del mismo contexto", async () => {
  const user: User = {
    id: "persona",
    display_name: "Persona anterior",
    email: "persona@tfm.test",
    scope_id: "a",
    status: "active",
    created_at: "",
    updated_at: "",
  };
  const me = {
    user: { ...user, id: "actor" },
    capabilities: [
      { capability: "accounts.read", scope_id: "a", resource_id: null },
    ],
  } as Me;
  let listDone!: (value: Page<User>) => void;
  let summaryDone!: (value: UsersSummary) => void;
  vi.spyOn(accountsApi, "users")
    .mockResolvedValueOnce({
      count: 1,
      next: null,
      previous: null,
      results: [user],
    })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          listDone = resolve;
        }),
    );
  vi.spyOn(accountsApi, "summary")
    .mockResolvedValueOnce({ total: 1, active: 1, pending: 0, inactive: 0 })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          summaryDone = resolve;
        }),
    );
  render(<AccountsPage me={me} refresh={vi.fn()} navigate={vi.fn()} />);
  const total = await screen.findByRole("button", { name: "Todos: 1" });
  await screen.findByText("Persona anterior");
  await userEvent.type(
    screen.getByLabelText("Buscar nombre o correo"),
    "sin coincidencia",
  );
  await userEvent.click(screen.getByRole("button", { name: "Buscar" }));
  expect(screen.getByRole("button", { name: "Todos: 1" })).toBe(total);
  expect(screen.getByText("Persona anterior")).toBeTruthy();
  await act(async () => {
    listDone({ count: 0, next: null, previous: null, results: [] });
    summaryDone({ total: 0, active: 0, pending: 0, inactive: 0 });
  });
  await screen.findByText("No encontramos usuarios con estos filtros.");
});
