// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  ColumnVisibility,
  TableColumnHeader,
  useTableColumns,
} from "./TableColumns";
const definitions = [
  { id: "identity", label: "Identidad", width: 240, essential: true },
  { id: "area", label: "Área", width: 180 },
  {
    id: "actions",
    label: "Acciones",
    width: 240,
    minWidth: 240,
    essential: true,
  },
];
function Table({
  user = "synthetic-a",
  authorization = "read",
}: {
  user?: string;
  authorization?: string;
}) {
  const layout = useTableColumns(definitions, {
    userId: user,
    tableId: "test",
    authorization,
  });
  return (
    <>
      <ColumnVisibility label="Columnas de prueba" layout={layout} />
      <table>
        <thead>
          <tr>
            {definitions.map((column) => (
              <TableColumnHeader
                key={column.id}
                column={column}
                layout={layout}
              />
            ))}
          </tr>
        </thead>
      </table>
    </>
  );
}
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});
it("arrastre escribe solo al terminar; teclado respeta límites y restaura anchos entre visitas", async () => {
  const stored = vi.spyOn(Storage.prototype, "setItem");
  const view = render(<Table />);
  const actions = screen.getByRole("separator", { name: "Ancho de Acciones" });
  expect(actions.getAttribute("aria-valuemin")).toBe("240");
  const separator = screen.getByRole("separator", {
    name: "Ancho de Identidad",
  });
  fireEvent.pointerDown(separator, { clientX: 100, pointerId: 1 });
  fireEvent.pointerMove(separator, { clientX: 150, pointerId: 1 });
  fireEvent.pointerMove(separator, { clientX: 180, pointerId: 1 });
  expect(stored).not.toHaveBeenCalled();
  expect(separator.getAttribute("aria-valuenow")).toBe("320");
  fireEvent.pointerUp(separator, { pointerId: 1 });
  expect(stored).toHaveBeenCalledOnce();
  view.unmount();
  render(<Table />);
  expect(
    screen
      .getByRole("separator", { name: "Ancho de Identidad" })
      .getAttribute("aria-valuenow"),
  ).toBe("320");
  screen.getByRole("separator", { name: "Ancho de Identidad" }).focus();
  await userEvent.keyboard("{End}{ArrowRight}");
  expect(
    screen
      .getByRole("separator", { name: "Ancho de Identidad" })
      .getAttribute("aria-valuenow"),
  ).toBe("640");
  await userEvent.keyboard("{Home}");
  expect(
    screen
      .getByRole("separator", { name: "Ancho de Identidad" })
      .getAttribute("aria-valuenow"),
  ).toBe("140");
});
it("columnas esenciales quedan visibles y una cuenta o permiso distinto no hereda ajustes", async () => {
  const { rerender } = render(<Table />);
  await userEvent.click(screen.getByText("Columnas de prueba"));
  expect(
    screen
      .getByRole("checkbox", { name: "Identidad · Esencial" })
      .matches(":disabled"),
  ).toBe(true);
  await userEvent.click(screen.getByRole("checkbox", { name: "Área" }));
  expect(screen.queryByRole("columnheader", { name: "Área" })).toBeNull();
  rerender(<Table user="synthetic-b" />);
  expect(screen.getByRole("columnheader", { name: "Área" })).toBeTruthy();
  rerender(<Table authorization="read+update" />);
  expect(screen.getByRole("columnheader", { name: "Área" })).toBeTruthy();
});
it("corrupción no rompe la tabla y restablecer recupera columnas y anchos", async () => {
  localStorage.setItem("bigic.table.v1:synthetic-a:test", "{");
  render(<Table />);
  await userEvent.click(screen.getByText("Columnas de prueba"));
  expect(screen.getByText(/Se descartaron preferencias/)).toBeTruthy();
  await userEvent.click(screen.getByRole("checkbox", { name: "Área" }));
  await userEvent.click(
    screen.getByRole("button", { name: "Restablecer columnas y anchos" }),
  );
  expect(screen.getByRole("columnheader", { name: "Área" })).toBeTruthy();
});
