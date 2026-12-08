// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, MemoryRouter, useLocation } from "react-router";
import { RouteLoadingBoundary } from "./RouteLoadingBoundary";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function Page() {
  if (useLocation().pathname === "/bad") throw new Error("Internal chunk path");
  return <h1>Página recuperada</h1>;
}
it("un fallo al cargar muestra recuperación explícita y permite navegar a otra página", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  render(
    <MemoryRouter initialEntries={["/bad"]}>
      <Link to="/good">Inicio</Link>
      <RouteLoadingBoundary>
        <Page />
      </RouteLoadingBoundary>
    </MemoryRouter>,
  );
  expect(screen.getByRole("alert").textContent).toContain(
    "No se pudo cargar esta página",
  );
  expect(screen.queryByText("Internal chunk path")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Volver a cargar la página" }),
  ).toBeTruthy();
  await userEvent.click(screen.getByRole("link", { name: "Inicio" }));
  await screen.findByRole("heading", { name: "Página recuperada" });
});
