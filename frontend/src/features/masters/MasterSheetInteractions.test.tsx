// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MasterGrid } from "./MasterGrid";
import type { ColumnFilters } from "./MasterColumnFilters";
import type { GridField } from "./gridTypes";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const fields: GridField[] = [
  {
    id: "code",
    label: "Código",
    source_name: "Codigo",
    is_key: true,
    retired: false,
  },
  {
    id: "period",
    label: "Periodo",
    source_name: "Periodo",
    is_key: false,
    retired: false,
  },
  {
    id: "text",
    label: "Descripción",
    source_name: "Descripcion",
    is_key: false,
    retired: false,
  },
];
const rows = [
  { id: "one", values: { code: "001", period: "202610", text: "Anterior" } },
  { id: "two", values: { code: "002", period: "202610", text: "Segundo" } },
];
it("selecciona filas y columnas y edita texto largo en una sola operación reversible", async () => {
  const save = vi.fn();
  render(
    <MasterGrid
      fields={fields}
      rows={rows}
      readOnly={false}
      onSaveChanges={save}
    />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Seleccionar fila 1" }),
  );
  expect(
    screen
      .getByRole("button", { name: "Seleccionar fila 1" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  await userEvent.click(
    screen.getByRole("button", { name: "Seleccionar columna Descripción" }),
  );
  expect(
    screen
      .getByRole("button", { name: "Seleccionar columna Descripción" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  await userEvent.click(screen.getByText("Opciones de hoja"));
  await userEvent.click(
    screen.getByRole("button", { name: "Editor de celda" }),
  );
  const input = screen.getByRole("textbox", {
    name: "Contenido completo de Descripción",
  });
  const text = "Primera línea\n" + "Texto largo ".repeat(100);
  fireEvent.change(input, { target: { value: text } });
  fireEvent.change(input, { target: { value: text + "Final" } });
  await userEvent.click(
    screen.getByRole("button", { name: "Aplicar al lote" }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Cerrar opciones de hoja" }),
  );
  expect(save).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Deshacer" }));
  expect(
    screen.getByRole("button", { name: "Descripción, fila 1: Anterior" }),
  ).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Rehacer" }));
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  expect(save.mock.calls[0][0].updates[0].values.text).toBe(text + "Final");
});
it("aplicar un filtro con cambios pendientes exige resolver el buffer antes de consultar", async () => {
  const filter = vi.fn();
  const save = vi.fn();
  render(
    <MasterGrid
      fields={fields}
      rows={rows}
      readOnly={false}
      onSaveChanges={save}
      onFilterChange={filter}
    />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Descripción, fila 1: Anterior" }),
  );
  await userEvent.keyboard("Pendiente");
  await userEvent.click(
    screen.getByRole("button", { name: "Filtrar columna Código" }),
  );
  await userEvent.type(
    screen.getByRole("textbox", { name: "Contiene" }),
    "001",
  );
  await userEvent.click(screen.getByRole("button", { name: "Aplicar filtro" }));
  expect(
    screen.getByRole("heading", { name: "Cambios sin guardar" }),
  ).toBeTruthy();
  await userEvent.click(
    screen.getByRole("button", { name: "Continuar editando" }),
  );
  expect(filter).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: "Descripción, fila 1: Pendiente" }),
  ).toBeTruthy();
});
it("un clic selecciona; cuatro flechas navegan; escribir reemplaza y las flechas del input conservan el cursor", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  render(
    <MasterGrid
      fields={fields}
      rows={rows}
      readOnly={false}
      onSaveChanges={save}
    />,
  );
  const cell = (name: string) => screen.getByRole("button", { name });
  await userEvent.click(cell("Descripción, fila 1: Anterior"));
  expect(
    cell("Descripción, fila 1: Anterior")
      .closest("td")
      ?.getAttribute("aria-selected"),
  ).toBe("true");
  for (const [key, name] of [
    ["{ArrowDown}", "Descripción, fila 2: Segundo"],
    ["{ArrowLeft}", "Periodo, fila 2: 202610"],
    ["{ArrowUp}", "Periodo, fila 1: 202610"],
    ["{ArrowRight}", "Descripción, fila 1: Anterior"],
  ]) {
    await userEvent.keyboard(key);
    expect(document.activeElement).toBe(cell(name));
  }
  await userEvent.keyboard("Nuevo");
  const input = screen.getByRole("textbox", {
    name: "Valor de Descripción",
  }) as HTMLInputElement;
  expect(input.value).toBe("Nuevo");
  await userEvent.keyboard("{ArrowLeft}");
  expect(input.selectionStart).toBe(4);
  expect(document.activeElement).toBe(input);
  await userEvent.keyboard("{Escape}");
  await userEvent.keyboard("{F2}");
  expect(
    (
      screen.getByRole("textbox", {
        name: "Valor de Descripción",
      }) as HTMLInputElement
    ).value,
  ).toBe("Anterior");
  await userEvent.keyboard("{Escape}");
  await userEvent.keyboard("Final");
  expect(save).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][0]).toEqual({
    updates: [{ id: "one", values: { text: "Final" } }],
    creates: [],
  });
});
it.each([false, true])(
  "campo protegido y solo lectura no se reemplazan al escribir; lectura=%s",
  async (readOnly) => {
    render(
      <MasterGrid
        fields={fields}
        rows={rows}
        readOnly={readOnly}
        onSaveChanges={vi.fn()}
      />,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Periodo, fila 1: 202610" }),
    );
    await userEvent.keyboard("123{F2}");
    expect(screen.queryByRole("textbox")).toBeNull();
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Descripción, fila 1: Anterior" }),
    );
    if (readOnly) {
      await userEvent.keyboard("cambio");
      expect(screen.queryByRole("textbox")).toBeNull();
    }
  },
);
it("Gestionar columnas cambia la hoja en lectura, fija la clave y no oculta una columna filtrada", async () => {
  function Sheet() {
    const [filters, setFilters] = useState<ColumnFilters>({ text: "Norte" });
    return (
      <MasterGrid
        fields={fields}
        rows={rows}
        readOnly
        filters={filters}
        onFilterChange={setFilters}
      />
    );
  }
  render(<Sheet />);
  await userEvent.click(
    screen.getByRole("button", { name: "Descripción, fila 1: Anterior" }),
  );
  const summary = screen.getByText(/^Gestionar columnas/);
  await userEvent.click(summary);
  const checkbox = screen.getByRole("checkbox", {
    name: /Descripción.*Filtrada/,
  }) as HTMLInputElement;
  expect(checkbox.disabled).toBe(true);
  expect(
    (
      screen.getByRole("checkbox", {
        name: /Código.*Siempre visible/,
      }) as HTMLInputElement
    ).disabled,
  ).toBe(true);
  await userEvent.click(checkbox);
  expect(
    screen.getByRole("columnheader", { name: /Descripción/ }),
  ).toBeTruthy();
  await userEvent.click(
    screen.getByRole("button", { name: /Filtrar columna Descripción/ }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Limpiar filtro" }));
  const available = screen.getByRole("checkbox", { name: "Descripción" });
  await userEvent.click(available);
  expect(
    screen.queryByRole("columnheader", { name: /Descripción/ }),
  ).toBeNull();
  const selected = document.querySelector<HTMLElement>(
    'td[aria-selected="true"]',
  )!;
  expect(
    within(selected).getByRole("button", { name: /Periodo/ }),
  ).toBeTruthy();
  await userEvent.click(available);
  expect(
    screen.getByRole("columnheader", { name: /Descripción/ }),
  ).toBeTruthy();
});
