// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./app/App";
import { authApi } from "./features/auth/api";
import { api, type Me } from "./shared/api/accessClient";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  api.clear();
  localStorage.clear();
});
it("el rail conserva foco al abrir una sección y recupera navegación completa en móvil", async () => {
  let matches = false;
  const listeners = new Set<() => void>();
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation(() => ({
      get matches() {
        return matches;
      },
      addEventListener: (_type: string, callback: () => void) =>
        listeners.add(callback),
      removeEventListener: (_type: string, callback: () => void) =>
        listeners.delete(callback),
    })),
  );
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  history.replaceState(null, "", "/profile");
  const me: Me = {
    user: {
      id: "actor",
      scope_id: "a",
      display_name: "Nombre completo sintético",
      email: "actor@tfm.test",
      status: "active",
      created_at: "",
      updated_at: "",
    },
    capabilities: [],
    configuration: {
      sections: ["profile", "security", "own_permissions"],
      contexts: [],
      permission_groups: [],
    },
    session: {
      idle_expires_at: new Date(Date.now() + 60_000).toISOString(),
      absolute_expires_at: new Date(Date.now() + 120_000).toISOString(),
    },
  };
  vi.spyOn(authApi, "me").mockResolvedValue(me);
  vi.spyOn(authApi, "activity").mockResolvedValue(undefined);
  render(<App />);
  await screen.findByRole("heading", { name: "Mi perfil" });
  const nav = within(screen.getByRole("navigation", { name: "Principal" }));
  await userEvent.click(
    screen.getByRole("button", { name: "Colapsar barra lateral" }),
  );
  expect(nav.queryByRole("link", { name: "Mi perfil" })).toBeNull();
  const configuration = nav.getByRole("button", { name: "Configuración" });
  expect(configuration.getAttribute("aria-expanded")).toBe("false");
  await userEvent.click(configuration);
  expect(configuration.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector(".workspace.is-collapsed")).toBeTruthy();
  const flyout = screen.getByRole("dialog", { name: "Configuración" });
  expect(within(flyout).getByRole("link", { name: "Mi perfil" })).toBeTruthy();
  expect(document.activeElement).toBe(
    within(flyout).getByRole("button", { name: "Cerrar Configuración" }),
  );
  await userEvent.keyboard("{Escape}");
  expect(document.activeElement).toBe(configuration);
  act(() => {
    matches = true;
    listeners.forEach((callback) => callback());
  });
  await userEvent.click(screen.getByRole("button", { name: "Abrir menú" }));
  expect(document.querySelector(".workspace.is-collapsed")).toBeNull();
  expect(nav.getByRole("link", { name: "Mi perfil" })).toBeTruthy();
  await userEvent.keyboard("{Escape}");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Abrir menú" }),
  );
  act(() => {
    matches = false;
    listeners.forEach((callback) => callback());
  });
  expect(document.querySelector(".workspace.is-collapsed")).toBeTruthy();
  expect(nav.queryByRole("link", { name: "Mi perfil" })).toBeNull();
});
