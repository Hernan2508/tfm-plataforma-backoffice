// @vitest-environment jsdom
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import {
  WorkspaceNavigationProvider,
  useWorkspaceNavigation,
} from "./WorkspaceNavigation";
import { QuickNavigation } from "./QuickNavigation";
import { Sidebar } from "./Sidebar";
import { InterfacePreferences } from "./InterfacePreferences";
import { catalogApi } from "../../features/catalog/api";
import { MasterGrid } from "../../features/masters/MasterGrid";
import {
  syntheticMe,
  syntheticMaster,
  syntheticDraft,
} from "../../features/masters/testFixtures";
import { api, ApiError, type Me } from "../../shared/api/accessClient";
import {
  readInterfaceOptions,
  writeInterfaceOptions,
  defaultInterfaceOptions,
} from "./workspacePreferences";
const saveGrid = vi.fn().mockResolvedValue(undefined);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  api.clear();
  saveGrid.mockClear();
});
function Harness({ grid = false }: { grid?: boolean }) {
  const nav = useWorkspaceNavigation();
  return (
    <>
      <Sidebar
        me={nav.me}
        collapsed={nav.options.collapsed}
        toggleCollapsed={() =>
          nav.change({ collapsed: !nav.options.collapsed })
        }
        navigationRef={createRef<HTMLElement>()}
        dismissNotice={vi.fn()}
      />
      <QuickNavigation />
      <main id="content">
        <h1 tabIndex={-1}>Hoja sintética</h1>
      </main>
      <InterfacePreferences />
      {grid && (
        <MasterGrid
          fields={syntheticDraft.schema.fields}
          rows={[
            {
              id: "synthetic-row",
              values: { [syntheticDraft.schema.fields[0].id]: "001" },
            },
          ]}
          readOnly={false}
          onSaveChanges={saveGrid}
        />
      )}
    </>
  );
}
function Root({ me = syntheticMe, grid = false }: { me?: Me; grid?: boolean }) {
  return (
    <MemoryRouter initialEntries={[`/masters/${syntheticMaster.id}`]}>
      <WorkspaceNavigationProvider me={me}>
        <Harness grid={grid} />
      </WorkspaceNavigationProvider>
    </MemoryRouter>
  );
}
it("busca solo destinos con lectura vigente y no fabrica operaciones de ETL", async () => {
  vi.spyOn(catalogApi, "masters").mockResolvedValue({
    results: [
      syntheticMaster,
      {
        ...syntheticMaster,
        id: "blocked",
        name: "Oculta sintética",
        available_operations: ["masters.edit"],
      },
    ],
  });
  render(<Root />);
  const navigation = screen.getByRole("navigation", { name: "Principal" });
  expect(
    [
      ...navigation.querySelectorAll<HTMLElement>(
        ":scope > a, .sidebar-section-trigger",
      ),
    ].map((item) => item.getAttribute("aria-label")),
  ).toEqual([
    "Inicio",
    "Maestras",
    "Cargas de trabajo",
    "ETL",
    "Reportería",
    "Configuración",
  ]);
  await screen.findByRole("link", { name: syntheticMaster.name });
  expect(screen.queryByRole("link", { name: "Oculta sintética" })).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Buscar páginas (Ctrl+K)" }),
  );
  const dialog = screen.getByRole("dialog", { name: "Ir a una página" });
  const search = within(dialog).getByRole("textbox", {
    name: "Buscar en tus accesos",
  });
  expect(document.activeElement).toBe(search);
  await userEvent.type(search, "Oculta");
  expect(within(dialog).queryByRole("link")).toBeNull();
  await userEvent.clear(search);
  await userEvent.type(search, "ETL");
  expect(
    within(dialog).getByRole("link", { name: /ETL Próximamente/ }),
  ).toBeTruthy();
});
it.each([true, false])(
  "Maestra Personal figura en la barra lateral según la lectura vigente (%s)",
  async (allowed) => {
    const personal = {
      ...syntheticMaster,
      id: "personal-sintetica",
      name: "Maestra Personal",
      kind: "personal" as const,
      period_granularity: "day" as const,
      available_operations: allowed ? (["masters.read"] as const) : [],
    };
    vi.spyOn(catalogApi, "masters").mockResolvedValue({
      results: [
        syntheticMaster,
        {
          ...personal,
          available_operations: [...personal.available_operations],
        },
      ],
    });
    render(<Root />);
    await screen.findByRole("link", { name: syntheticMaster.name });
    const link = screen.queryByRole("link", { name: personal.name });
    if (allowed)
      expect(link?.getAttribute("href")).toBe(`/masters/${personal.id}`);
    else expect(link).toBeNull();
  },
);
it("favoritos se guardan por acción y desaparecen ante revocación y cambio de cuenta", async () => {
  vi.spyOn(catalogApi, "masters").mockResolvedValue({
    results: [syntheticMaster],
  });
  const { rerender } = render(<Root />);
  await screen.findByRole("link", { name: syntheticMaster.name });
  await userEvent.click(
    screen.getByRole("button", {
      name: `Agregar a favoritos: ${syntheticMaster.name}`,
    }),
  );
  expect(readInterfaceOptions(syntheticMe.user.id).favorites).toEqual([
    `/masters/${syntheticMaster.id}`,
  ]);
  const revoked = { ...syntheticMe, capabilities: [] };
  rerender(<Root me={revoked} />);
  expect(screen.queryByRole("link", { name: syntheticMaster.name })).toBeNull();
  await waitFor(() =>
    expect(readInterfaceOptions(syntheticMe.user.id).favorites).toEqual([]),
  );
  rerender(
    <Root
      me={{
        ...syntheticMe,
        user: { ...syntheticMe.user, id: "other-synthetic" },
      }}
    />,
  );
  expect(screen.queryByText("Favoritos")).toBeNull();
});
it.each([false, true])(
  "Ctrl+K conserva buffer y devuelve foco a celda tras desmontar input (ampliada=%s)",
  async (expanded) => {
    const focus = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
      this: HTMLElement,
      options?: FocusOptions,
    ) {
      // Native modal dialogs keep outside elements inert until their cleanup closes them.
      const modal = document.querySelector("dialog[open]");
      if (modal && !modal.contains(this)) return;
      focus.call(this, options);
    });
    vi.spyOn(catalogApi, "masters").mockResolvedValue({
      results: [syntheticMaster],
    });
    render(<Root grid />);
    await screen.findByRole("link", { name: syntheticMaster.name });
    if (expanded)
      await userEvent.click(
        screen.getByRole("button", { name: "Ampliar hoja" }),
      );
    await userEvent.dblClick(
      screen.getByRole("button", { name: "Código, fila 1: 001" }),
    );
    const originalInput = screen.getByRole("textbox", {
      name: "Valor de Código",
    });
    fireEvent.change(originalInput, {
      target: { value: "Pendiente sintético" },
    });
    await userEvent.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog", {
      name: "Ir a una página",
    });
    expect(document.activeElement).toBe(
      within(dialog).getByRole("textbox", { name: "Buscar en tus accesos" }),
    );
    expect(originalInput.isConnected).toBe(false);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    const cell = screen.getByRole("button", {
      name: "Código, fila 1: Pendiente sintético",
    });
    expect(document.activeElement).toBe(cell);
    expect(screen.getByRole("heading", { name: "Hoja sintética" })).not.toBe(
      document.activeElement,
    );
    expect(
      screen
        .getByRole("region", { name: "Hoja de datos" })
        .className.includes("is-expanded"),
    ).toBe(expanded);
    expect(saveGrid).not.toHaveBeenCalled();
  },
);
it("panel colapsado conserva rail, tiene tooltip y Escape devuelve el foco", async () => {
  vi.spyOn(catalogApi, "masters").mockResolvedValue({
    results: [syntheticMaster],
  });
  writeInterfaceOptions(syntheticMe.user.id, {
    ...defaultInterfaceOptions,
    collapsed: true,
  });
  render(<Root />);
  const trigger = screen.getByRole("button", { name: "Maestras" });
  trigger.focus();
  expect(await screen.findByRole("tooltip")).toBeTruthy();
  await userEvent.click(trigger);
  const panel = screen.getByRole("dialog", { name: "Maestras" });
  expect(
    await within(panel).findByRole("link", { name: syntheticMaster.name }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Expandir barra lateral" }),
  ).toBeTruthy();
  await userEvent.keyboard("{Escape}");
  expect(document.activeElement).toBe(trigger);
});
it("preferencias explicitan alcance, son inmediatas y no guardan filas", async () => {
  vi.spyOn(catalogApi, "masters").mockResolvedValue({ results: [] });
  render(<Root />);
  await userEvent.click(screen.getByText("Preferencias de interfaz"));
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Texto de navegación y cabeceras" }),
    "large",
  );
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Movimiento" }),
    "reduced",
  );
  expect(readInterfaceOptions(syntheticMe.user.id)).toMatchObject({
    text: "large",
    motion: "reduced",
  });
  expect(JSON.stringify(localStorage)).not.toContain("values");
});
it("403 del catálogo retira los destinos anteriores y ofrece recuperación", async () => {
  const load = vi
    .spyOn(catalogApi, "masters")
    .mockRejectedValue(new ApiError(403, "denied"));
  render(<Root />);
  await screen.findByRole("alert");
  await userEvent.click(
    screen.getByRole("button", { name: "Buscar páginas (Ctrl+K)" }),
  );
  expect(
    within(screen.getByRole("dialog", { name: "Ir a una página" })).queryByRole(
      "link",
      { name: syntheticMaster.name },
    ),
  ).toBeNull();
  expect(load).toHaveBeenCalledOnce();
});
