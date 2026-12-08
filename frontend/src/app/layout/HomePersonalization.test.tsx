// @vitest-environment jsdom
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import {
  WorkspaceNavigationProvider,
  useWorkspaceNavigation,
} from "./WorkspaceNavigation";
import { HomePage } from "../../features/home/HomePage";
import { Sidebar } from "./Sidebar";
import { workspaceSections } from "../navigation";
import { syntheticMe } from "../../features/masters/testFixtures";
import { catalogApi } from "../../features/catalog/api";
import { readInterfaceOptions } from "./workspacePreferences";
import { api } from "../../shared/api/accessClient";
function Body() {
  const nav = useWorkspaceNavigation();
  return (
    <>
      <Sidebar
        me={nav.me}
        collapsed={false}
        toggleCollapsed={vi.fn()}
        dismissNotice={vi.fn()}
        navigationRef={createRef<HTMLElement>()}
      />
      <HomePage
        me={nav.me}
        sections={workspaceSections(nav.me)}
        cardPreferences={{
          order: nav.options.homeOrder,
          hidden: nav.options.homeHidden,
          onChange: (next) =>
            nav.change({ homeOrder: next.order, homeHidden: next.hidden }),
        }}
      />
    </>
  );
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  api.clear();
});
it("ordena y oculta tarjetas con restauración sin retirar módulos del menú", async () => {
  vi.spyOn(catalogApi, "masters").mockResolvedValue({ results: [] });
  render(
    <MemoryRouter>
      <WorkspaceNavigationProvider me={syntheticMe}>
        <Body />
      </WorkspaceNavigationProvider>
    </MemoryRouter>,
  );
  const home = within(document.querySelector<HTMLElement>(".home-page")!);
  await userEvent.click(home.getByText("Personalizar tarjetas de Inicio"));
  await userEvent.click(
    home.getByRole("button", { name: "Mover Maestras arriba" }),
  );
  expect(document.querySelector(".home-links strong")?.textContent).toBe(
    "Maestras",
  );
  await userEvent.click(
    home.getByRole("checkbox", { name: "Mostrar Maestras" }),
  );
  expect(home.queryByRole("link", { name: /^Maestras/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Maestras" })).toBeTruthy();
  expect(readInterfaceOptions(syntheticMe.user.id).homeHidden).toEqual([
    "masters",
  ]);
  await userEvent.click(
    home.getByRole("button", { name: "Restablecer Inicio" }),
  );
  expect(home.getByRole("link", { name: /^Maestras/ })).toBeTruthy();
  expect(document.querySelector(".home-links strong")?.textContent).toBe(
    "Configuración",
  );
});
it("una cuenta distinta no hereda orden/ocultación y las tarjetas sin acceso no se personalizan", async () => {
  vi.spyOn(catalogApi, "masters").mockResolvedValue({ results: [] });
  const Root = ({ other = false }: { other?: boolean }) => (
    <MemoryRouter>
      <WorkspaceNavigationProvider
        me={
          other
            ? {
                ...syntheticMe,
                user: { ...syntheticMe.user, id: "other" },
                capabilities: [],
              }
            : syntheticMe
        }
      >
        <Body />
      </WorkspaceNavigationProvider>
    </MemoryRouter>
  );
  const { rerender } = render(<Root />);
  await userEvent.click(screen.getByText("Personalizar tarjetas de Inicio"));
  await userEvent.click(screen.getByRole("checkbox", { name: "Mostrar ETL" }));
  rerender(<Root other />);
  await userEvent.click(screen.getByText("Personalizar tarjetas de Inicio"));
  expect(
    (screen.getByRole("checkbox", { name: "Mostrar ETL" }) as HTMLInputElement)
      .checked,
  ).toBe(true);
  expect(
    screen.queryByRole("checkbox", { name: "Mostrar Maestras" }),
  ).toBeNull();
});
