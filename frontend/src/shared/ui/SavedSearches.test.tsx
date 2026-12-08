// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SavedSearches } from "./SavedSearches";
const sanitize = (raw: unknown) => {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as { search?: unknown };
  return typeof value.search === "string" && value.search.length <= 150
    ? { search: value.search }
    : null;
};
afterEach(() => {
  cleanup();
  localStorage.clear();
});
it("guarda solo por acción explícita, recupera y borra; límite cinco y aislamiento por cuenta/acceso", async () => {
  const apply = vi.fn();
  const { rerender } = render(
    <SavedSearches
      userId="a"
      feature="test"
      authorization="read"
      current={{ search: "correo-sintético@tfm.test" }}
      sanitize={sanitize}
      onApply={apply}
    />,
  );
  expect(localStorage.length).toBe(0);
  await userEvent.click(screen.getByText(/Búsquedas guardadas/));
  for (let i = 1; i <= 5; i++) {
    await userEvent.clear(
      screen.getByRole("textbox", { name: "Nombre de búsqueda" }),
    );
    await userEvent.type(
      screen.getByRole("textbox", { name: "Nombre de búsqueda" }),
      `Vista ${i}`,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Guardar búsqueda" }),
    );
  }
  await userEvent.type(
    screen.getByRole("textbox", { name: "Nombre de búsqueda" }),
    "otra",
  );
  expect(
    screen
      .getByRole("button", { name: "Guardar búsqueda" })
      .matches(":disabled"),
  ).toBe(true);
  await userEvent.click(
    screen.getByRole("button", { name: "Recuperar Vista 1" }),
  );
  expect(apply).toHaveBeenCalledWith({ search: "correo-sintético@tfm.test" });
  await userEvent.click(screen.getByRole("button", { name: "Borrar Vista 1" }));
  expect(
    screen.queryByRole("button", { name: "Recuperar Vista 1" }),
  ).toBeNull();
  rerender(
    <SavedSearches
      userId="b"
      feature="test"
      authorization="read"
      current={{ search: "" }}
      sanitize={sanitize}
      onApply={apply}
    />,
  );
  expect(
    screen.queryByRole("button", { name: "Recuperar Vista 2" }),
  ).toBeNull();
  rerender(
    <SavedSearches
      userId="a"
      feature="test"
      authorization="revoked"
      current={{ search: "" }}
      sanitize={() => null}
      onApply={apply}
    />,
  );
  expect(screen.getByText(/Se descartaron búsquedas/)).toBeTruthy();
});
it("criterios corruptos o sobredimensionados se rechazan igual al leer y no ejecutan consultas", async () => {
  const apply = vi.fn();
  localStorage.setItem("bigic.searches.v1:a:test", "x".repeat(33000));
  render(
    <SavedSearches
      userId="a"
      feature="test"
      authorization="read"
      current={{ search: "x".repeat(151) }}
      sanitize={sanitize}
      onApply={apply}
    />,
  );
  await userEvent.click(screen.getByText(/Búsquedas guardadas/));
  expect(screen.getByText(/Se descartaron búsquedas/)).toBeTruthy();
  await userEvent.type(
    screen.getByRole("textbox", { name: "Nombre de búsqueda" }),
    "Demasiado",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar búsqueda" }),
  );
  expect(screen.getByText(/Los criterios no son compatibles/)).toBeTruthy();
  expect(apply).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
});
it("fallo al recuperar muestra aviso local sin romper el panel", async () => {
  render(
    <SavedSearches
      userId="a"
      feature="test"
      authorization="read"
      current={{ search: "criterio" }}
      sanitize={sanitize}
      onApply={() => {
        throw new Error("invalid period");
      }}
    />,
  );
  await userEvent.click(screen.getByText(/Búsquedas guardadas/));
  await userEvent.type(
    screen.getByRole("textbox", { name: "Nombre de búsqueda" }),
    "Periodo",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar búsqueda" }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Recuperar Periodo" }),
  );
  expect(screen.getByText(/No se pudo recuperar la búsqueda/)).toBeTruthy();
});
