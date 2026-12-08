// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  MasterResponsibilityPicker,
  type ResponsibilityCandidate,
} from "./MasterResponsibilityPicker";
import { mastersApi } from "./api";
import { api } from "../../shared/api/accessClient";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
const a: ResponsibilityCandidate = {
  id: "a",
  display_name: "Ana Sintética",
  role: "supervisor",
};
const b: ResponsibilityCandidate = {
  id: "b",
  display_name: "Beto Sintético",
  role: null,
};
function picker() {
  const change = vi.fn();
  function Picker() {
    const [selected, setSelected] = useState<ResponsibilityCandidate>();
    return (
      <MasterResponsibilityPicker
        masterId="master-synthetic"
        context="picker-authorized-context"
        disabled={false}
        selected={selected}
        onChange={(value) => {
          change(value);
          setSelected(value);
        }}
      />
    );
  }
  render(
    <dialog open>
      <Picker />
    </dialog>,
  );
  return change;
}
it("abre listado inicial con roles y pagina con teclado; elegir no guarda nada", async () => {
  const candidates = vi
    .spyOn(mastersApi, "responsibilityCandidates")
    .mockImplementation(async (_id, page) => ({
      count: 26,
      next: page === 1 ? "?page=2" : null,
      previous: page === 2 ? "?page=1" : null,
      results:
        page === 1
          ? [a, b]
          : [
              {
                ...a,
                id: "c",
                display_name: "Celia Sintética",
                role: "operator",
              },
            ],
    }));
  const update = vi.spyOn(mastersApi, "updateResponsibilities");
  const change = picker();
  expect(candidates).not.toHaveBeenCalled();
  const combo = screen.getByRole("combobox", { name: "Persona a designar" });
  await userEvent.click(combo);
  const option = await screen.findByRole("option", {
    name: "Ana Sintética · Supervisor",
  });
  expect(
    option.closest(".master-person-dropdown")?.parentElement?.tagName,
  ).toBe("DIALOG");
  expect(
    screen.getByRole("option", { name: "Beto Sintético · Sin rol asignado" }),
  ).toBeTruthy();
  expect(candidates).toHaveBeenLastCalledWith(
    "master-synthetic",
    1,
    "",
    expect.any(AbortSignal),
  );
  await userEvent.keyboard("{PageDown}");
  await screen.findByRole("option", { name: "Celia Sintética · Operador" });
  expect(candidates).toHaveBeenLastCalledWith(
    "master-synthetic",
    2,
    "",
    expect.any(AbortSignal),
  );
  await userEvent.keyboard("{PageUp}");
  await screen.findByRole("option", { name: "Ana Sintética · Supervisor" });
  await userEvent.keyboard("{ArrowDown}{Enter}");
  expect(change).toHaveBeenLastCalledWith(b);
  expect((combo as HTMLInputElement).value).toBe(
    "Beto Sintético · Sin rol asignado",
  );
  expect(combo.getAttribute("aria-expanded")).toBe("false");
  expect(update).not.toHaveBeenCalled();
});
it("consulta q en servidor, bloquea Enter antiguo durante debounce y limpia selección y búsqueda", async () => {
  const candidates = vi
    .spyOn(mastersApi, "responsibilityCandidates")
    .mockImplementation(async (_id, _page, q) => ({
      count: 1,
      next: null,
      previous: null,
      results: q ? [b] : [a],
    }));
  const change = picker();
  const combo = screen.getByRole("combobox", { name: "Persona a designar" });
  await userEvent.click(combo);
  await screen.findByRole("option", { name: "Ana Sintética · Supervisor" });
  await userEvent.type(combo, "Beto");
  await userEvent.keyboard("{Enter}");
  expect(change.mock.calls.every(([value]) => value === undefined)).toBe(true);
  await screen.findByRole("option", {
    name: "Beto Sintético · Sin rol asignado",
  });
  expect(candidates).toHaveBeenLastCalledWith(
    "master-synthetic",
    1,
    "Beto",
    expect.any(AbortSignal),
  );
  await userEvent.keyboard("{Enter}");
  expect(change).toHaveBeenLastCalledWith(b);
  await userEvent.click(
    screen.getByRole("button", { name: "Abrir personas candidatas" }),
  );
  await screen.findByRole("option", { name: "Ana Sintética · Supervisor" });
  await userEvent.click(
    screen.getByRole("button", { name: "Limpiar selección y búsqueda" }),
  );
  expect(change).toHaveBeenLastCalledWith(undefined);
  expect((combo as HTMLInputElement).value).toBe("");
  await userEvent.keyboard("{Escape}");
  expect(combo.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(combo);
});
it("muestra error/reintento y vacío de servidor sin personas inventadas", async () => {
  const candidates = vi
    .spyOn(mastersApi, "responsibilityCandidates")
    .mockRejectedValueOnce(new TypeError("Fallo sintético"))
    .mockResolvedValue({ count: 0, next: null, previous: null, results: [] });
  picker();
  await userEvent.click(
    screen.getByRole("combobox", { name: "Persona a designar" }),
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Reintentar candidatos" }),
  );
  await screen.findByText(/No hay candidatos activos/);
  expect(screen.queryByRole("option")).toBeNull();
  await waitFor(() => expect(candidates).toHaveBeenCalledTimes(2));
});
