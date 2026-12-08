// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../App";
import { authApi } from "../../features/auth/api";
import { catalogApi } from "../../features/catalog/api";
import { notificationsApi } from "../../features/notifications/api";
import { workSummaryApi } from "../../features/workspace/WorkSummary";
import {
  syntheticMe,
  syntheticMaster,
} from "../../features/masters/testFixtures";
import { api } from "../../shared/api/accessClient";
const me = {
  ...syntheticMe,
  user: {
    ...syntheticMe.user,
    area_memberships: [
      {
        area: { id: "area-synthetic", code: "COM", name: "Área sintética COM" },
        role: "supervisor" as const,
      },
    ],
  },
};
beforeEach(() => {
  me.session = {
    idle_expires_at: new Date(Date.now() + 1_800_000).toISOString(),
    absolute_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  };
  localStorage.clear();
  history.replaceState(null, "", "/");
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(authApi, "me").mockResolvedValue(me);
  vi.spyOn(authApi, "activity").mockResolvedValue(undefined);
  vi.spyOn(catalogApi, "masters").mockResolvedValue({
    results: [syntheticMaster],
  });
  vi.spyOn(notificationsApi, "list").mockResolvedValue({
    count: 0,
    unread_count: 0,
    next: null,
    previous: null,
    results: [],
  });
  vi.spyOn(workSummaryApi, "get").mockResolvedValue({
    readable_masters_total: 1,
    drafts: { total: 0, items: [] },
    imports: { total: 0, items: [] },
    recent_versions: { total: 0, items: [] },
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  api.clear();
});
it("cabecera agrega solo búsqueda y ayuda; Mi trabajo y preferencias están en Mi cuenta con rol real", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Inicio" });
  expect(
    screen.getByRole("tab", { name: "Módulos", selected: true }),
  ).toBeTruthy();
  expect(document.querySelectorAll(".topbar-actions button")).toHaveLength(5);
  expect(screen.queryByText("Mi trabajo")).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: `Menú de ${me.user.display_name}` }),
  );
  const panel = screen.getByRole("dialog", { name: "Mi cuenta" });
  expect(within(panel).getByText(me.user.display_name)).toBeTruthy();
  expect(within(panel).getByText("Supervisor")).toBeTruthy();
  expect(within(panel).getByText("Área sintética COM")).toBeTruthy();
  await userEvent.click(within(panel).getByText("Mi trabajo"));
  await within(panel).findByText(
    /No tienes borradores ni importaciones pendientes/,
  );
  await userEvent.click(within(panel).getByText("Preferencias de interfaz"));
  await userEvent.selectOptions(
    within(panel).getByRole("combobox", {
      name: "Texto de navegación y cabeceras",
    }),
    "large",
  );
  await userEvent.selectOptions(
    within(panel).getByRole("combobox", {
      name: "Densidad de navegación y tarjetas",
    }),
    "compact",
  );
  expect(
    document.querySelector(".app-shell")?.getAttribute("data-interface-text"),
  ).toBe("large");
  expect(
    document
      .querySelector(".app-shell")
      ?.getAttribute("data-interface-density"),
  ).toBe("compact");
  expect(workSummaryApi.get).toHaveBeenCalledOnce();
});
it("ayuda es contextual y las rutas comunes tienen breadcrumb sin acceso a auditoría", async () => {
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  render(<App />);
  await screen.findByRole("heading", { name: "Inicio" });
  await userEvent.click(
    screen.getByRole("button", { name: "Ayuda de esta página" }),
  );
  expect(screen.getByRole("dialog", { name: "Ayuda · Inicio" })).toBeTruthy();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(screen.getByRole("link", { name: /^ETL/ }));
  await screen.findByRole("heading", { name: "ETL" });
  const crumbs = screen.getByRole("navigation", { name: "Ruta de navegación" });
  expect(within(crumbs).getByRole("link", { name: "Inicio" })).toBeTruthy();
  expect(crumbs.querySelector('[aria-current="page"]')?.textContent).toBe(
    "ETL",
  );
  expect(screen.queryByRole("link", { name: "Actividad" })).toBeNull();
  now += 3000;
  await userEvent.click(within(crumbs).getByRole("link", { name: "Inicio" }));
  await screen.findByRole("heading", { name: "Inicio" });
  await waitFor(() => expect(workSummaryApi.get).toHaveBeenCalledTimes(2));
});
it("perder la sesión retira inmediatamente búsqueda, favoritos y resumen", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Inicio" });
  await screen.findByText("1");
  act(() => api.onSessionLost("session_expired"));
  await screen.findByRole("heading", { name: "Inicia sesión" });
  expect(
    screen.queryByRole("button", { name: "Buscar páginas (Ctrl+K)" }),
  ).toBeNull();
  expect(screen.queryByRole("navigation", { name: "Principal" })).toBeNull();
  expect(
    screen.queryByRole("region", { name: "Resumen de mi espacio" }),
  ).toBeNull();
});
