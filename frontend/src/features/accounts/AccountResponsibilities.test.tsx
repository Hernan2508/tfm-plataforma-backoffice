// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api, type Master } from "../../shared/api/accessClient";
import {
  AccountResponsibilities,
  type UserResponsibilities,
} from "./AccountResponsibilities";
const person = "Persona sintética";
function master(id: string, name = `Maestra ${id}`): Master {
  return {
    id,
    scope_id: "scope-a",
    name,
    synthetic: true,
    kind: "matriz_unica",
    capabilities: [],
    available_operations: [],
    responsibles: [{ id: "target", display_name: person }],
  };
}
function catalog(
  masters: Master[] = [],
  change: Partial<UserResponsibilities> = {},
): UserResponsibilities {
  return {
    masters,
    available: true,
    busy: false,
    error: "",
    reload: vi.fn(),
    ...change,
  };
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it("mantiene la fila compacta, busca localmente entre varias maestras y restaura foco al cerrar", async () => {
  const request = vi.spyOn(api, "request");
  render(
    <AccountResponsibilities
      userId="target"
      userName={person}
      context="authority-a"
      catalog={catalog(
        Array.from({ length: 12 }, (_, index) => master(String(index + 1))),
      )}
    />,
  );
  const trigger = screen.getByRole("button", {
    name: `Consultar maestras a cargo de ${person}`,
  });
  expect(trigger.textContent).toBe("12 maestras");
  expect(screen.queryByText("Maestra 1")).toBeNull();
  expect(screen.queryByRole("list")).toBeNull();
  await userEvent.click(trigger);
  const dialog = screen.getByRole("dialog", {
    name: `Maestras a cargo de ${person}`,
  });
  expect(within(dialog).getAllByRole("listitem")).toHaveLength(12);
  await userEvent.type(
    within(dialog).getByRole("searchbox", {
      name: "Buscar entre estas maestras",
    }),
    "Maestra 11",
  );
  expect(within(dialog).getAllByRole("listitem")).toHaveLength(1);
  expect(within(dialog).getByText("Maestra 11")).toBeTruthy();
  const close = within(dialog).getByRole("button", { name: "Cerrar" });
  expect(close.closest("footer")).toBeTruthy();
  expect(close.querySelector("svg")).toBeTruthy();
  await userEvent.click(close);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  await userEvent.click(trigger);
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(request).not.toHaveBeenCalled();
});
it("cambiar persona o autoridad descarta contenido y no reabre al restaurar el contexto", async () => {
  const data = catalog([master("private", "Maestra del contexto anterior")]);
  const view = render(
    <AccountResponsibilities
      userId="target"
      userName={person}
      context="authority-a"
      catalog={data}
    />,
  );
  await userEvent.click(screen.getByRole("button"));
  await screen.findByText("Maestra del contexto anterior");
  view.rerender(
    <AccountResponsibilities
      userId="another"
      userName="Otra persona"
      context="authority-a"
      catalog={data}
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("Maestra del contexto anterior")).toBeNull();
  expect(screen.getByText("Sin asignaciones")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  view.rerender(
    <AccountResponsibilities
      userId="another"
      userName="Otra persona"
      context="authority-b"
      catalog={data}
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(
    <AccountResponsibilities
      userId="another"
      userName="Otra persona"
      context="authority-a"
      catalog={data}
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("cambiar catálogo o perder disponibilidad retira la lista y la búsqueda anterior", async () => {
  const initial = catalog(
    Array.from({ length: 10 }, (_, index) => master(String(index))),
  );
  const view = render(
    <AccountResponsibilities
      userId="target"
      userName={person}
      context="authority"
      catalog={initial}
    />,
  );
  await userEvent.click(screen.getByRole("button"));
  await userEvent.type(screen.getByRole("searchbox"), "Maestra 9");
  view.rerender(
    <AccountResponsibilities
      userId="target"
      userName={person}
      context="authority"
      catalog={catalog([master("new", "Maestra nueva")])}
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("searchbox")).toBeNull();
  await userEvent.click(screen.getByRole("button"));
  expect(screen.getByText("Maestra nueva")).toBeTruthy();
  expect(screen.queryByText("Maestra 9")).toBeNull();
  view.rerender(
    <AccountResponsibilities
      userId="target"
      userName={person}
      context="authority"
      catalog={catalog([], { available: false })}
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByText("Sin información consultable")).toBeTruthy();
});
it("carga y error no muestran asignaciones anteriores y el reintento usa el catálogo existente", async () => {
  const reload = vi.fn();
  const existing = [master("old", "Nombre anterior")];
  const view = render(
    <AccountResponsibilities
      userId="target"
      userName={person}
      context="authority"
      catalog={catalog(existing, { busy: true })}
    />,
  );
  await userEvent.click(screen.getByRole("button"));
  expect(screen.getByRole("status").textContent).toBe(
    "Consultando responsabilidades…",
  );
  expect(screen.queryByText("Nombre anterior")).toBeNull();
  view.rerender(
    <AccountResponsibilities
      userId="target"
      userName={person}
      context="authority"
      catalog={catalog(existing, { error: "service_unavailable", reload })}
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  await userEvent.click(screen.getByRole("button"));
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(screen.queryByText("Nombre anterior")).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Reintentar consulta" }),
  );
  expect(reload).toHaveBeenCalledOnce();
});
it.each([true, false])(
  "distingue vacío consultable de catálogo incompleto, incluso legado sin tipo=%s",
  async (typed) => {
    const view = render(
      <AccountResponsibilities
        userId="target"
        userName={person}
        context="authority"
        catalog={catalog()}
      />,
    );
    const empty = screen.getByText("Sin asignaciones");
    expect(empty.textContent).toContain("en el catálogo que puedes consultar");
    expect(screen.queryByRole("button")).toBeNull();
    const { responsibles: _responsibles, ...incomplete } = master("incomplete");
    view.rerender(
      <AccountResponsibilities
        userId="target"
        userName={person}
        context="authority"
        catalog={catalog([
          { ...incomplete, kind: typed ? incomplete.kind : undefined },
        ])}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button").textContent).toBe("0 conocidas");
    await userEvent.click(screen.getByRole("button"));
    expect(
      screen.getByText(/Hay designaciones pendientes de consultar/),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "No hay asignaciones confirmadas para esta persona en la parte consultada.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText(
        "Sin maestras asignadas en este catálogo consultable.",
      ),
    ).toBeNull();
  },
);
