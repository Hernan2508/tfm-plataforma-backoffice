// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider, ThemeButton, THEME_KEY } from "./ThemeProvider";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.removeItem(THEME_KEY);
});
function media(dark: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockReturnValue({
      matches: dark,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  );
}
it("respeta el sistema inicialmente y conserva una preferencia explícita al remontar", async () => {
  media(true);
  const first = render(
    <ThemeProvider>
      <ThemeButton />
    </ThemeProvider>,
  );
  expect(document.documentElement.dataset.theme).toBe("dark");
  await userEvent.click(
    screen.getByRole("button", { name: "Activar tema claro" }),
  );
  expect(localStorage.getItem(THEME_KEY)).toBe("light");
  first.unmount();
  render(
    <ThemeProvider>
      <ThemeButton />
    </ThemeProvider>,
  );
  expect(document.documentElement.dataset.theme).toBe("light");
});
it("funciona sin storage y no escribe ningún dato de sesión", async () => {
  media(false);
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("storage bloqueado");
  });
  const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("storage bloqueado");
  });
  render(
    <ThemeProvider>
      <ThemeButton />
    </ThemeProvider>,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Activar tema oscuro" }),
  );
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(set).toHaveBeenCalledWith(THEME_KEY, "dark");
  expect(set).toHaveBeenCalledOnce();
});
it("ignora preferencias desconocidas y usa el sistema", () => {
  media(false);
  localStorage.setItem(THEME_KEY, "desconocido");
  render(
    <ThemeProvider>
      <ThemeButton />
    </ThemeProvider>,
  );
  expect(document.documentElement.dataset.theme).toBe("light");
});
