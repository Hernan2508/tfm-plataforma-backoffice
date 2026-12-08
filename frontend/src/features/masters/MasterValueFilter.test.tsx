// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  MasterValueFilter,
  selectedValue,
  toggleSelectedValue,
  type MasterFacetOptions,
} from "./MasterValueFilter";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
it("distingue null, vacío y espacios y conserva excepciones a una búsqueda literal", () => {
  const values = [null, "", " ", "ÁREA", "área"].map((value, index) => ({
    key: String(index).repeat(64),
    value,
    count: 1,
  }));
  const selection = {
    mode: "search" as const,
    search: "Á",
    include_keys: [],
    exclude_keys: [],
  };
  expect(values.map((value) => selectedValue(value, selection))).toEqual([
    false,
    false,
    false,
    true,
    false,
  ]);
  const includeNull = toggleSelectedValue(values[0], selection, true);
  const excludeMatch = toggleSelectedValue(values[3], includeNull, false);
  expect(values.map((value) => selectedValue(value, excludeMatch))).toEqual([
    true,
    false,
    false,
    false,
    false,
  ]);
  const onlySpace = toggleSelectedValue(
    values[2],
    { mode: "values", keys: [] },
    true,
  );
  expect(values.map((value) => selectedValue(value, onlySpace))).toEqual([
    false,
    false,
    true,
    false,
    false,
  ]);
});
const field = {
  id: "field",
  label: "Nombre",
  source_name: "Nombre",
  is_key: false,
  retired: false,
};
function setup() {
  const load = vi.fn<MasterFacetOptions["load"]>().mockResolvedValue({
    context: {
      kind: "version",
      id: "version",
      schema_id: "schema",
      revision: null,
    },
    field_id: "field",
    matched_row_count: 1,
    distinct_count: 1,
    values: [{ key: "a".repeat(64), value: "Ejemplo", count: 1 }],
    next_cursor: "next",
  });
  const facets: MasterFacetOptions = {
    contextKey: "version",
    filters: {},
    load,
    validate: vi.fn(),
    onApply: vi.fn(),
    onSort: vi.fn(),
    commit: vi.fn(),
    validateCommit: vi.fn(),
    onClear: vi.fn(),
    restore: vi.fn(),
  };
  render(<MasterValueFilter field={field} facets={facets} disabled={false} />);
  return { facets, load };
}
it("recupera la búsqueda anterior tras escribir y borrar antes del debounce", async () => {
  vi.useFakeTimers();
  const { load } = setup();
  await act(async () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Filtrar columna Nombre" }),
    ),
  );
  const input = screen.getByRole("textbox", { name: "Buscar valores" });
  fireEvent.change(input, { target: { value: "x" } });
  fireEvent.change(input, { target: { value: "" } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(load).toHaveBeenCalledTimes(2);
  expect(load.mock.calls[1][1]).toBe("");
  expect(
    (screen.getByRole("button", { name: "Aplicar" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
});
it("descarta la ordenación preparada y no reutiliza un cursor tras fallar otra búsqueda", async () => {
  vi.useFakeTimers();
  const { facets, load } = setup();
  await act(async () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Filtrar columna Nombre" }),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Ordenar Z–A" }));
  load.mockRejectedValueOnce(new Error("fallo sintético"));
  fireEvent.change(screen.getByRole("textbox", { name: "Buscar valores" }), {
    target: { value: "otro" },
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(screen.queryByRole("button", { name: "Cargar más" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(facets.commit).not.toHaveBeenCalled();
  expect(facets.onSort).not.toHaveBeenCalled();
});
