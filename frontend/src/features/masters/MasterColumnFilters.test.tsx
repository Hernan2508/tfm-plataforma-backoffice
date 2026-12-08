// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ColumnFilters } from "./MasterColumnFilters";
import { MasterGrid } from "./MasterGrid";
import { syntheticDraft, keyId, textId } from "./testFixtures";
import { mastersApi } from "./api";
import { api } from "../../shared/api/accessClient";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it.each([320, 390])(
  "desplegable completo en %s px y dentro del diálogo que lo contiene",
  async (width) => {
    vi.stubGlobal("innerWidth", width);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this.classList.contains("master-column-filter-popup"))
          return {
            width: parseFloat(this.style.width),
            height: 280,
          } as DOMRect;
        return this.tagName === "DIALOG"
          ? ({ left: 16, right: width - 16, top: 0, bottom: 600 } as DOMRect)
          : ({
              left: width - 30,
              right: width + 14,
              top: 100,
              bottom: 144,
            } as DOMRect);
      },
    );
    render(
      <dialog open>
        <MasterGrid
          fields={syntheticDraft.schema.fields}
          rows={[]}
          readOnly
          onFilterChange={vi.fn()}
        />
      </dialog>,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Filtrar columna Código" }),
    );
    const popup = screen.getByRole("dialog", { name: "Filtro de Código" });
    expect(popup.parentElement?.tagName).toBe("DIALOG");
    expect(parseFloat(popup.style.left)).toBeGreaterThanOrEqual(24);
    expect(
      parseFloat(popup.style.left) + parseFloat(popup.style.width),
    ).toBeLessThanOrEqual(width - 24);
    await userEvent.keyboard("{Escape}");
    expect(
      screen.queryByRole("dialog", { name: "Filtro de Código" }),
    ).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Filtrar columna Código" }),
    );
  },
);
it("combina filtros en cabeceras, indica activos y limpia con retorno de foco", async () => {
  const change = vi.fn();
  function Filters() {
    const [filters, setFilters] = useState<ColumnFilters>({});
    return (
      <MasterGrid
        fields={syntheticDraft.schema.fields}
        rows={[]}
        readOnly
        filters={filters}
        onFilterChange={(value) => {
          change(value);
          setFilters(value);
        }}
      />
    );
  }
  render(<Filters />);
  const trigger = screen.getByRole("button", {
    name: "Filtrar columna Código",
  });
  await userEvent.click(trigger);
  expect(
    screen.getByRole("dialog", { name: "Filtro de Código" }).parentElement,
  ).toBe(document.body);
  expect(document.activeElement).toBe(screen.getByLabelText("Contiene"));
  await userEvent.type(screen.getByLabelText("Contiene"), "ABC");
  await userEvent.click(screen.getByRole("button", { name: "Aplicar filtro" }));
  expect(document.activeElement).toBe(trigger);
  await userEvent.click(
    screen.getByRole("button", { name: "Filtrar columna Descripción" }),
  );
  await userEvent.type(screen.getByLabelText("Contiene"), "Norte");
  await userEvent.click(screen.getByRole("button", { name: "Aplicar filtro" }));
  expect(change).toHaveBeenLastCalledWith({
    [keyId]: "ABC",
    [textId]: "Norte",
  });
  expect(document.querySelectorAll("[data-filter-active]").length).toBe(2);
  await userEvent.click(trigger);
  await userEvent.click(screen.getByRole("button", { name: "Limpiar filtro" }));
  expect(change).toHaveBeenLastCalledWith({ [textId]: "Norte" });
  await userEvent.click(
    screen.getByRole("button", { name: /Filtrar columna Descripción/ }),
  );
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  const description = screen.getByRole("button", {
    name: /Filtrar columna Descripción/,
  });
  expect(document.activeElement).toBe(description);
  await userEvent.click(description);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("dialog")).toBeNull();
  await userEvent.click(description);
  await userEvent.click(screen.getByRole("button", { name: "Limpiar filtro" }));
  expect(change).toHaveBeenLastCalledWith({});
});
it("envía el mismo JSON de columnas a las cuatro lecturas y omite filtros vacíos", async () => {
  const request = vi.spyOn(api, "request").mockResolvedValue({});
  const filters = { [keyId]: "ABC", [textId]: "Norte" };
  await mastersApi.rows("m", "d", 2, "", undefined, filters);
  await mastersApi.versionRows("m", "v", 2, "", undefined, filters);
  await mastersApi.sourceRows("m", "s", 2, undefined, filters);
  await mastersApi.importRows(
    "m",
    "d",
    "i",
    2,
    "",
    "error",
    undefined,
    filters,
  );
  for (const [path] of request.mock.calls) {
    const url = new URL(path, "http://synthetic.test");
    expect(JSON.parse(url.searchParams.get("column_filters")!)).toEqual(
      filters,
    );
    expect(url.searchParams.get("page")).toBe("2");
    expect(url.searchParams.has("q")).toBe(false);
  }
  await mastersApi.rows("m", "d", 1, "", undefined, {});
  expect(
    new URL(request.mock.calls[4][0], "http://synthetic.test").searchParams.has(
      "column_filters",
    ),
  ).toBe(false);
});
