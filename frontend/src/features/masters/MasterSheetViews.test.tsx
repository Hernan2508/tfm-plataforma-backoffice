// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { MasterGrid } from "./MasterGrid";
import { MasterLegendHelp } from "./MasterLegendHelp";
import { MasterImportGuide } from "./MasterImportGuide";
import { syntheticDraft, syntheticImport } from "./testFixtures";
const fields = syntheticDraft.schema.fields;
const rows = [
  {
    id: "synthetic-row",
    values: { [fields[0].id]: "001", [fields[1].id]: "Anterior" },
  },
];
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});
it("amplía sin remontar ni perder buffer, contiene foco y Escape devuelve al botón", async () => {
  const save = vi.fn();
  render(
    <>
      <button>Fuera</button>
      <MasterGrid
        fields={fields}
        rows={rows}
        readOnly={false}
        onSaveChanges={save}
      />
    </>,
  );
  const table = screen.getByRole("grid");
  await userEvent.click(screen.getByRole("button", { name: "Ampliar hoja" }));
  expect(
    screen.getByRole("region", { name: "Hoja de datos" }).className,
  ).toContain("is-expanded");
  screen.getByRole("button", { name: "Fuera" }).focus();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Salir de hoja ampliada" }),
  );
  await userEvent.dblClick(
    screen.getByRole("button", { name: "Descripción, fila 1: Anterior" }),
  );
  fireEvent.change(
    screen.getByRole("textbox", { name: "Valor de Descripción" }),
    { target: { value: "Pendiente" } },
  );
  await userEvent.keyboard("{Tab}");
  await userEvent.click(
    screen.getByRole("button", { name: "Salir de hoja ampliada" }),
  );
  expect(screen.getByRole("grid")).toBe(table);
  expect(
    screen.getByRole("button", { name: "Descripción, fila 1: Pendiente" }),
  ).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Ampliar hoja" }));
  await userEvent.keyboard("{Escape}");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Ampliar hoja" }),
  );
});
it("redimensiona con teclado, reordena y cambia densidad sin escribir datos", async () => {
  const save = vi.fn();
  render(
    <MasterGrid
      fields={fields}
      rows={rows}
      readOnly={false}
      onSaveChanges={save}
    />,
  );
  const resize = screen.getByRole("separator", { name: "Ancho de Código" });
  resize.focus();
  await userEvent.keyboard("{End}");
  expect(resize.getAttribute("aria-valuenow")).toBe("640");
  await userEvent.keyboard("{Home}");
  expect(resize.getAttribute("aria-valuenow")).toBe("180");
  await userEvent.click(screen.getByText("Orden y columnas fijas"));
  await userEvent.click(
    screen.getByRole("button", { name: "Mover Descripción antes" }),
  );
  expect(
    screen.getAllByRole("columnheader")[1].getAttribute("aria-label"),
  ).toBe("Descripción");
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Densidad" }),
    "compact",
  );
  expect(
    screen.getByRole("region", { name: "Hoja de datos" }).className,
  ).toContain("is-compact");
  expect(save).not.toHaveBeenCalled();
});
it("la ayuda se abre por foco, cierra con Escape sin reabrir y con clic exterior", async () => {
  render(
    <>
      <MasterLegendHelp kind="acciones" />
      <button>Exterior</button>
    </>,
  );
  const trigger = screen.getByRole("button", { name: "Ayuda de acciones" });
  trigger.focus();
  expect(await screen.findByRole("dialog")).toBeTruthy();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  await userEvent.click(trigger);
  await userEvent.click(screen.getByRole("button", { name: "Exterior" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("recorre los tres pasos conservando el mismo staging y formulario sin confirmar automáticamente", async () => {
  const confirmed = vi.fn();
  render(
    <MemoryRouter>
      <MasterImportGuide
        masterId="synthetic-master"
        draftId="synthetic-draft"
        preview={{ ...syntheticImport, can_confirm: true }}
        disabled={false}
        diagnostics={<p>Diagnóstico sintético</p>}
      >
        <div data-testid="staging">
          <button onClick={confirmed}>Revalidar sintético</button>
          <form className="master-preview-confirm-form">
            <input aria-label="Aceptación sintética" />
          </form>
        </div>
      </MasterImportGuide>
    </MemoryRouter>,
  );
  const staging = screen.getByTestId("staging");
  await userEvent.click(screen.getByRole("button", { name: "3. Confirmar" }));
  await userEvent.type(
    screen.getByRole("textbox", { name: "Aceptación sintética" }),
    "conservar",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "1. Archivo · recibido" }),
  );
  expect(screen.getByTestId("staging")).toBe(staging);
  expect(
    screen.getByRole("heading", { name: "Archivo recibido" }),
  ).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: /2. Incidencias/ }));
  await userEvent.click(screen.getByRole("button", { name: "3. Confirmar" }));
  expect(
    (
      screen.getByRole("textbox", {
        name: "Aceptación sintética",
      }) as HTMLInputElement
    ).value,
  ).toBe("conservar");
  expect(confirmed).not.toHaveBeenCalled();
});
it("guarda vistas solo por acción explícita y bloquea aplicarlas con buffer pendiente", async () => {
  const filter = vi.fn();
  render(
    <MasterGrid
      fields={fields}
      rows={rows}
      readOnly={false}
      filters={{ [fields[1].id]: "sintético" }}
      onFilterChange={filter}
      onSaveChanges={vi.fn()}
      viewIdentity={{
        userId: "u",
        masterId: "m",
        schemaId: "s",
        authorization: "read",
        context: "c",
      }}
    />,
  );
  expect(localStorage.length).toBe(0);
  await userEvent.click(screen.getByText(/Vistas personales/));
  await userEvent.type(
    screen.getByRole("textbox", { name: "Nombre de la vista" }),
    "Mi vista sintética",
  );
  await userEvent.click(screen.getByRole("button", { name: "Guardar vista" }));
  expect(localStorage.length).toBe(1);
  await userEvent.click(
    screen.getByRole("button", { name: "Aplicar vista Mi vista sintética" }),
  );
  expect(filter).toHaveBeenCalledWith({ [fields[1].id]: "sintético" });
  await userEvent.dblClick(
    screen.getByRole("button", { name: "Descripción, fila 1: Anterior" }),
  );
  fireEvent.change(
    screen.getByRole("textbox", { name: "Valor de Descripción" }),
    { target: { value: "Pendiente" } },
  );
  await userEvent.keyboard("{Tab}");
  filter.mockClear();
  await userEvent.click(
    screen.getByRole("button", { name: "Aplicar vista Mi vista sintética" }),
  );
  expect(
    screen.getByRole("heading", { name: "Cambios sin guardar" }),
  ).toBeTruthy();
  expect(filter).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Continuar editando" }),
  );
  expect(
    screen.getByRole("button", { name: "Descripción, fila 1: Pendiente" }),
  ).toBeTruthy();
});
it("muestra antes/después local bajo revisión opcional y guarda el batch original sin confirmación adicional", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  render(
    <MasterGrid
      fields={fields}
      rows={rows}
      readOnly={false}
      onSaveChanges={save}
    />,
  );
  await userEvent.dblClick(
    screen.getByRole("button", { name: "Descripción, fila 1: Anterior" }),
  );
  fireEvent.change(
    screen.getByRole("textbox", { name: "Valor de Descripción" }),
    { target: { value: "Después sintético" } },
  );
  await userEvent.keyboard("{Tab}");
  const changed = screen.getByRole("button", {
    name: "Descripción, fila 1: Después sintético",
  });
  expect(
    screen.getByRole("button", { name: "Revisar cambios" }).closest("details")
      ?.open,
  ).toBe(false);
  expect(
    screen.getByRole("button", { name: "Descartar cambios" }).closest("details")
      ?.open,
  ).toBe(false);
  await userEvent.click(screen.getByText("Opciones de hoja"));
  expect(
    screen.getByRole("button", { name: "Descartar cambios" }),
  ).toBeTruthy();
  expect(changed.closest("td")?.hasAttribute("data-pending")).toBe(true);
  await userEvent.click(
    screen.getByRole("button", { name: "Revisar cambios" }),
  );
  await screen.findByRole("columnheader", { name: "Antes" });
  expect(screen.getByRole("cell", { name: "Anterior" })).toBeTruthy();
  expect(screen.getByRole("cell", { name: "Después sintético" })).toBeTruthy();
  expect(
    screen.getByText(/Revisar antes de guardar.*1 columnas/, {
      selector: "summary",
    }),
  ).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Ir a Descripción, fila 1" }),
  );
  await waitFor(() => expect(document.activeElement).toBe(changed));
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.calls[0][0]).toEqual({
    updates: [
      { id: "synthetic-row", values: { [fields[1].id]: "Después sintético" } },
    ],
    creates: [],
  });
});
it("calcula offsets de columnas fijas con el ancho real y permite desfijar la clave", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1100);
  render(<MasterGrid fields={fields} rows={rows} readOnly />);
  await userEvent.click(screen.getByText("Orden y columnas fijas"));
  await userEvent.click(
    screen.getByRole("checkbox", { name: "Fijar Descripción" }),
  );
  const code = screen.getByRole("columnheader", { name: "Código" });
  const description = screen.getByRole("columnheader", { name: "Descripción" });
  expect(description.style.left).toBe("278px");
  const resize = screen.getByRole("separator", { name: "Ancho de Código" });
  resize.focus();
  await userEvent.keyboard("{Home}");
  expect(code.style.width).toBe("180px");
  expect(description.style.left).toBe("238px");
  fireEvent.pointerDown(resize, { clientX: 100, pointerId: 1 });
  fireEvent.pointerMove(resize, { clientX: 140, pointerId: 1 });
  fireEvent.pointerUp(resize, { pointerId: 1 });
  expect(code.style.width).toBe("220px");
  await userEvent.click(screen.getByRole("checkbox", { name: "Fijar Código" }));
  expect(code.hasAttribute("data-pinned")).toBe(false);
  expect(description.style.left).toBe("58px");
});
