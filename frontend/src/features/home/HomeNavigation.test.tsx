// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { HomeNavigation } from "./HomeNavigation";
afterEach(cleanup);
it("agrupa módulos/favoritos/recientes con navegación por teclado y destinos conservados", async () => {
  render(
    <MemoryRouter>
      <HomeNavigation
        sections={[]}
        favorites={[{ path: "/profile", label: "Mi perfil", icon: "user" }]}
        recent={[{ path: "/security", label: "Seguridad", icon: "lock" }]}
      />
    </MemoryRouter>,
  );
  const modules = screen.getByRole("tab", { name: "Módulos" });
  modules.focus();
  await userEvent.keyboard("{ArrowRight}");
  expect(
    screen
      .getByRole("tab", { name: "Favoritos" })
      .getAttribute("aria-selected"),
  ).toBe("true");
  expect(
    screen.getByRole("link", { name: "Mi perfil" }).getAttribute("href"),
  ).toBe("/profile");
  expect(screen.queryByRole("link", { name: "Seguridad" })).toBeNull();
  await userEvent.keyboard("{End}");
  expect(
    screen.getByRole("link", { name: "Seguridad" }).getAttribute("href"),
  ).toBe("/security");
  await userEvent.keyboard("{Home}");
  expect(modules.getAttribute("aria-selected")).toBe("true");
  expect(screen.queryByRole("link")).toBeNull();
});
