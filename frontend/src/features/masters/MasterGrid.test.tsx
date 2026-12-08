// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MasterGrid } from "./MasterGrid";
import { ApiError } from "../../shared/api/accessClient";
import type { GridField, GridRow } from "./gridTypes";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const fields: GridField[] = Array.from({ length: 62 }, (_, index) => ({
  id: `f${index}`,
  label: index === 0 ? "Código" : index === 1 ? "Periodo" : `Campo ${index}`,
  source_name: index === 1 ? "Periodo" : `Campo${index}`,
  is_key: index === 0,
  retired: false,
}));
const rows: GridRow[] = [
  { id: "row-a", values: { f0: "001", f1: "202610", f2: "A" } },
  { id: "row-b", values: { f0: "002", f1: "202610", f2: "B" } },
];

it("Maestra Personal completa Fecha protegida y conserva DNI de texto", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  const personal: GridField[] = [
    { ...fields[0], label: "DNI", source_name: "DNI", is_key: false },
    { ...fields[1], label: "Fecha", source_name: "Fecha", is_period: true },
  ];
  render(
    <MasterGrid
      fields={personal}
      rows={[]}
      period="2026-04-28"
      readOnly={false}
      onSaveChanges={save}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Agregar fila" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de DNI" }), {
    target: { value: "00001" },
  });
  const date = screen.getByRole("button", { name: "Fecha, fila 1: 20260428" });
  await userEvent.dblClick(date);
  expect(screen.queryByRole("textbox", { name: "Valor de Fecha" })).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  expect(save.mock.calls[0][0]).toEqual({
    updates: [],
    creates: [{ id: expect.any(String), values: { f0: "00001" } }],
  });
});

it("una columna Fecha sin marca de periodo sigue editable en maestras mensuales", async () => {
  render(
    <MasterGrid
      fields={[{ ...fields[0], label: "Fecha", source_name: "Fecha" }]}
      rows={[{ id: "a", values: { f0: "20260428" } }]}
      readOnly={false}
      onSaveChanges={vi.fn()}
    />,
  );
  await userEvent.dblClick(
    screen.getByRole("button", { name: "Fecha, fila 1: 20260428" }),
  );
  expect(screen.getByRole("textbox", { name: "Valor de Fecha" })).toBeTruthy();
});
it("acumula varias celdas con Tab y Enter y guarda una sola vez incluida la celda activa", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  render(
    <MasterGrid
      fields={fields.slice(0, 3)}
      rows={rows}
      readOnly={false}
      onSaveChanges={save}
    />,
  );
  await userEvent.dblClick(
    screen.getByRole("button", { name: "Código, fila 1: 001" }),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
    target: { value: "003" },
  });
  await userEvent.keyboard("{Tab}");
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Campo 2" }), {
    target: { value: "Primero" },
  });
  await userEvent.keyboard("{Enter}");
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Campo 2" }), {
    target: { value: "Segundo" },
  });
  expect(save).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][0]).toEqual({
    updates: [
      { id: "row-a", values: { f0: "003", f2: "Primero" } },
      { id: "row-b", values: { f2: "Segundo" } },
    ],
    creates: [],
  });
});
it("Escape revierte solo la celda activa conservando otras ediciones", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  render(
    <MasterGrid
      fields={fields.slice(0, 3)}
      rows={rows}
      readOnly={false}
      onSaveChanges={save}
    />,
  );
  await userEvent.dblClick(
    screen.getByRole("button", { name: "Código, fila 1: 001" }),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
    target: { value: "003" },
  });
  await userEvent.keyboard("{Tab}");
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Campo 2" }), {
    target: { value: "Descartar solo esto" },
  });
  await userEvent.keyboard("{Escape}");
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  expect(save.mock.calls[0][0]).toEqual({
    updates: [{ id: "row-a", values: { f0: "003" } }],
    creates: [],
  });
});
it("62 columnas de solo lectura no generan inputs masivos ni acciones de edición", () => {
  const save = vi.fn();
  render(
    <MasterGrid fields={fields} rows={rows} readOnly onSaveChanges={save} />,
  );
  expect(screen.queryAllByRole("textbox")).toHaveLength(0);
  expect(screen.queryByRole("button", { name: "Agregar fila" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Guardar cambios" })).toBeNull();
  const grid = within(screen.getByRole("grid"));
  fireEvent.doubleClick(
    grid.getByRole("button", { name: "Código, fila 1: 001" }),
  );
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByText(/^Gestionar columnas/));
  fireEvent.click(screen.getByRole("checkbox", { name: "Campo 61" }));
  expect(grid.queryByRole("columnheader", { name: "Campo 61" })).toBeNull();
  expect(grid.getByRole("columnheader", { name: /Código/ })).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
}, 15_000);
it("agrega al final con número global y periodo derivado pero envía solo valores editables", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  render(
    <MasterGrid
      fields={fields.slice(0, 3)}
      rows={rows.slice(0, 1)}
      totalCount={20000}
      period="2026-10"
      readOnly={false}
      onSaveChanges={save}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Agregar fila" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
    target: { value: "20001" },
  });
  expect(
    screen.getByRole("button", { name: "Periodo, fila 20001: 202610" }),
  ).toBeTruthy();
  await userEvent.keyboard("{Tab}");
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Campo 2" }), {
    target: { value: "Nueva fila" },
  });
  expect(save).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  const body = save.mock.calls[0][0];
  expect(body.updates).toEqual([]);
  expect(body.creates).toEqual([
    {
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      values: { f0: "20001", f2: "Nueva fila" },
    },
  ]);
});
it("409 conserva el buffer para copiar y no reintenta el guardado", async () => {
  const save = vi.fn().mockRejectedValue(new ApiError(409, "conflict"));
  render(
    <MasterGrid
      fields={fields.slice(0, 3)}
      rows={rows}
      readOnly={false}
      onSaveChanges={save}
    />,
  );
  await userEvent.dblClick(
    screen.getByRole("button", { name: "Código, fila 1: 001" }),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
    target: { value: "003" },
  });
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  await screen.findByText(/Tus cambios locales se conservan/);
  await userEvent.click(screen.getByText("Opciones de hoja"));
  expect(
    (
      screen.getByRole("textbox", {
        name: "Cambios pendientes para copiar",
      }) as HTMLTextAreaElement
    ).value,
  ).toContain("003");
  expect(
    screen
      .getByRole("button", { name: "Guardar cambios" })
      .matches(":disabled"),
  ).toBe(true);
  expect(save).toHaveBeenCalledTimes(1);
  await userEvent.click(
    screen.getByRole("button", { name: "Descartar cambios" }),
  );
  expect(
    screen.getByRole("button", { name: "Código, fila 1: 001" }),
  ).toBeTruthy();
});
it("un resultado incierto congela la edición y reintenta el mismo buffer", async () => {
  const save = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("fallo de red"))
    .mockResolvedValueOnce(undefined);
  render(
    <MasterGrid
      fields={fields.slice(0, 3)}
      rows={rows}
      readOnly={false}
      onSaveChanges={save}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Agregar fila" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
    target: { value: "003" },
  });
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  const retry = await screen.findByRole("button", {
    name: "Reintentar guardado",
  });
  await userEvent.click(screen.getByText("Opciones de hoja"));
  expect(
    screen.getByRole("button", { name: "Agregar fila" }).matches(":disabled"),
  ).toBe(true);
  expect(
    screen
      .getByRole("button", { name: "Descartar cambios" })
      .matches(":disabled"),
  ).toBe(true);
  await userEvent.click(retry);
  expect(save.mock.calls[1][0]).toEqual(save.mock.calls[0][0]);
});
it("retirada existente exige buffer limpio y confirmación; quitar fila local no hace HTTP", async () => {
  const remove = vi.fn().mockResolvedValue(undefined);
  const save = vi.fn();
  render(
    <MasterGrid
      fields={fields.slice(0, 3)}
      rows={rows}
      readOnly={false}
      onSaveChanges={save}
      onRemove={remove}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Agregar fila" }));
  expect(
    screen.getByRole("button", { name: "Retirar fila 1" }).matches(":disabled"),
  ).toBe(true);
  await userEvent.click(screen.getByRole("button", { name: "Retirar fila 3" }));
  expect(remove).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Retirar fila 1" }));
  expect(remove).not.toHaveBeenCalled();
  await userEvent.click(
    within(
      screen.getByRole("dialog", { name: "Confirmar retirada de fila" }),
    ).getByRole("button", { name: "Confirmar retirada de fila" }),
  );
  await waitFor(() => expect(remove).toHaveBeenCalledWith("row-a"));
});
it("pegado tabular protegido se rechaza completo y un bloque de filas válidas sigue local", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  render(
    <MasterGrid
      fields={fields.slice(0, 3)}
      rows={rows}
      readOnly={false}
      onSaveChanges={save}
    />,
  );
  const cell = screen.getByRole("button", { name: "Código, fila 1: 001" });
  fireEvent.paste(cell, {
    clipboardData: { getData: () => "003\tNo cambiar periodo" },
  });
  expect(screen.getByText(/El bloque incluye celdas protegidas/)).toBeTruthy();
  expect(
    screen
      .getByRole("button", { name: "Guardar cambios" })
      .matches(":disabled"),
  ).toBe(true);
  fireEvent.paste(cell, { clipboardData: { getData: () => "003\n004" } });
  expect(save).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  expect(save.mock.calls[0][0].updates).toEqual([
    { id: "row-a", values: { f0: "003" } },
    { id: "row-b", values: { f0: "004" } },
  ]);
});
it("revocar edición retira del render los cambios locales y las acciones", async () => {
  const save = vi.fn();
  const { rerender } = render(
    <MasterGrid
      fields={fields.slice(0, 3)}
      rows={rows}
      readOnly={false}
      onSaveChanges={save}
    />,
  );
  await userEvent.dblClick(
    screen.getByRole("button", { name: "Código, fila 1: 001" }),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
    target: { value: "LOCAL" },
  });
  rerender(
    <MasterGrid
      fields={fields.slice(0, 3)}
      rows={rows}
      readOnly
      onSaveChanges={save}
    />,
  );
  expect(screen.queryByText("LOCAL")).toBeNull();
  expect(screen.queryByRole("button", { name: "Agregar fila" })).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
});
it("400 permite corregir valores sin descartar otras ediciones ni filas nuevas", async () => {
  const save = vi
    .fn()
    .mockRejectedValueOnce(
      new ApiError(
        400,
        "validation_error",
        {},
        0,
        "El lote contiene claves repetidas; corrige las claves antes de guardar.",
      ),
    )
    .mockResolvedValueOnce(undefined);
  render(
    <MasterGrid
      fields={fields.slice(0, 3)}
      rows={rows}
      readOnly={false}
      onSaveChanges={save}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Agregar fila" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
    target: { value: "001" },
  });
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  await screen.findByText(
    "El lote contiene claves repetidas; corrige las claves antes de guardar.",
  );
  expect(
    screen
      .getByRole("button", { name: "Guardar cambios" })
      .matches(":disabled"),
  ).toBe(false);
  await userEvent.dblClick(
    screen.getByRole("button", { name: "Código, fila 3: 001" }),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Valor de Código" }), {
    target: { value: "003" },
  });
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar cambios" }),
  );
  expect(save.mock.calls[1][0].creates[0].id).toBe(
    save.mock.calls[0][0].creates[0].id,
  );
  expect(save.mock.calls[1][0].creates[0].values.f0).toBe("003");
});
