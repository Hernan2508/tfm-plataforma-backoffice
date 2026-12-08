// @vitest-environment jsdom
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
const fields = [
  {
    id: "code",
    label: "Código",
    source_name: "Codigo",
    is_key: true,
    retired: false,
  },
  {
    id: "note",
    label: "Nota",
    source_name: "Nota",
    is_key: false,
    retired: false,
  },
  {
    id: "period",
    label: "Periodo",
    source_name: "Periodo",
    is_key: false,
    retired: false,
  },
];
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("localiza solo referencias cargadas, revela columna y conserva edición pendiente y foco", async () => {
  const save = vi.fn();
  render(
    <MasterGrid
      fields={fields}
      rows={[
        { id: "loaded", values: { code: "001", note: "", period: "202610" } },
      ]}
      readOnly={false}
      onSaveChanges={save}
      diagnostics={[
        {
          code: "duplicate_key",
          severity: "error",
          row_ids: ["loaded", "not-loaded"],
          field_ids: ["code"],
          count: 2,
        },
        {
          code: "blank_value",
          severity: "warning",
          row_ids: ["loaded"],
          field_ids: ["note"],
          count: 1,
        },
      ]}
    />,
  );
  await userEvent.click(screen.getByText(/^Gestionar columnas/));
  await userEvent.click(screen.getByRole("checkbox", { name: "Nota" }));
  expect(screen.queryByRole("columnheader", { name: "Nota" })).toBeNull();
  await userEvent.dblClick(
    screen.getByRole("button", { name: "Código, fila 1: 001" }),
  );
  const input = screen.getByRole("textbox", { name: "Valor de Código" });
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(
    document.getElementById(input.getAttribute("aria-describedby")!)
      ?.textContent,
  ).toContain("Clave duplicada");
  fireEvent.change(input, { target: { value: "002" } });
  await userEvent.click(screen.getByText(/Incidencias de la página cargada/));
  const issue = screen.getByText(/Fila 1 · Nota/).closest("li")!;
  await userEvent.click(
    within(issue).getByRole("button", { name: "Localizar fila 1" }),
  );
  expect(screen.getByRole("columnheader", { name: "Nota" })).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Nota, fila 1: cadena vacía" }),
  );
  expect(
    screen.getByRole("button", { name: "Código, fila 1: 002" }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Localizar fila 2" })).toBeNull();
  expect(save).not.toHaveBeenCalled();
});
