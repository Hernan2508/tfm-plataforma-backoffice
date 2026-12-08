import { WorkspaceNavigationProvider } from "./WorkspaceNavigation";
// @vitest-environment jsdom
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { Sidebar } from "./Sidebar";
import { catalogApi } from "../../features/catalog/api";
import {
  syntheticMe,
  syntheticMaster,
} from "../../features/masters/testFixtures";
import { api } from "../../shared/api/accessClient";
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  api.clear();
});
it("muestra todas las maestras autorizadas devueltas por servidor sin hijo Catálogo", async () => {
  const load = vi.spyOn(catalogApi, "masters").mockResolvedValue({
    results: [
      syntheticMaster,
      { ...syntheticMaster, id: "other", name: "Otra maestra autorizada" },
      { ...syntheticMaster, id: "third", name: "Tercera maestra" },
      {
        ...syntheticMaster,
        id: "reference",
        name: "Marcador de pruebas",
        kind: undefined,
      },
    ],
  });
  const props = {
    me: syntheticMe,
    collapsed: false,
    toggleCollapsed: vi.fn(),
    dismissNotice: vi.fn(),
    navigationRef: createRef<HTMLElement>(),
  };
  const { rerender } = render(
    <MemoryRouter initialEntries={[`/masters/${syntheticMaster.id}`]}>
      <WorkspaceNavigationProvider me={syntheticMe}>
        <Sidebar {...props} />
      </WorkspaceNavigationProvider>
    </MemoryRouter>,
  );
  expect(
    await screen.findByRole("link", { name: "Tercera maestra" }),
  ).toBeTruthy();
  expect(screen.getByRole("link", { name: syntheticMaster.name })).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Otra maestra autorizada" }),
  ).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Catálogo" })).toBeNull();
  expect(
    screen.queryByRole("link", { name: "Marcador de pruebas" }),
  ).toBeNull();
  rerender(
    <MemoryRouter initialEntries={[`/masters/${syntheticMaster.id}`]}>
      <WorkspaceNavigationProvider me={syntheticMe}>
        <Sidebar {...props} />
      </WorkspaceNavigationProvider>
    </MemoryRouter>,
  );
  expect(load).toHaveBeenCalledTimes(1);
});
it("un fallo de carga ofrece reintento y no se presenta como catálogo vacío", async () => {
  const load = vi
    .spyOn(catalogApi, "masters")
    .mockRejectedValueOnce(new Error("fallo sintético"))
    .mockResolvedValueOnce({ results: [syntheticMaster] });
  render(
    <MemoryRouter initialEntries={["/masters"]}>
      <WorkspaceNavigationProvider me={syntheticMe}>
        <Sidebar
          me={syntheticMe}
          collapsed={false}
          toggleCollapsed={vi.fn()}
          dismissNotice={vi.fn()}
          navigationRef={createRef<HTMLElement>()}
        />
      </WorkspaceNavigationProvider>
    </MemoryRouter>,
  );
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByText("No hay maestras autorizadas.")).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Reintentar maestras" }),
  );
  expect(
    await screen.findByRole("link", { name: syntheticMaster.name }),
  ).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(2);
});
