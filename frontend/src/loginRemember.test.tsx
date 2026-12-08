// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./app/App";
import { api, ApiError, type Me } from "./shared/api/accessClient";
import { authApi } from "./features/auth/api";
import { notificationsApi } from "./features/notifications/api";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it.each([false, true])(
  "envía remember_me=%s explícito sin guardar credenciales en el cliente",
  async (remember) => {
    history.replaceState(null, "", "/login");
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    vi.spyOn(authApi, "me").mockRejectedValue(
      new ApiError(403, "not_authenticated"),
    );
    vi.spyOn(authApi, "activity").mockResolvedValue(undefined);
    vi.spyOn(notificationsApi, "list").mockResolvedValue({
      count: 0,
      unread_count: 0,
      next: null,
      previous: null,
      results: [],
    });
    const me: Me = {
      user: {
        id: "actor",
        display_name: "Persona sintética",
        email: "persona@tfm.test",
        status: "active",
        scope_id: "scope",
        created_at: "",
        updated_at: "",
      },
      capabilities: [],
      configuration: {
        sections: ["profile", "security", "own_permissions"],
        contexts: [],
        permission_groups: [],
      },
      session: {
        idle_expires_at: new Date(Date.now() + 60000).toISOString(),
        absolute_expires_at: new Date(Date.now() + 120000).toISOString(),
      },
    };
    const login = vi.spyOn(authApi, "login").mockResolvedValue(me);
    const storage = vi.spyOn(Storage.prototype, "setItem");
    const cookie = document.cookie;
    render(<App />);
    await screen.findByRole("heading", { name: "Inicia sesión" });
    const checkbox = screen.getByRole("checkbox", {
      name: "Recuérdame",
    }) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    expect(
      document.getElementById(checkbox.getAttribute("aria-describedby")!)
        ?.textContent,
    ).toMatch(/hasta 7 días.*Cerrar sesión/);
    expect(screen.getByLabelText("Correo").getAttribute("autocomplete")).toBe(
      "username",
    );
    expect(
      screen.getByLabelText("Contraseña").getAttribute("autocomplete"),
    ).toBe("current-password");
    if (remember) {
      checkbox.focus();
      await userEvent.keyboard(" ");
    }
    await userEvent.type(screen.getByLabelText("Correo"), "persona@tfm.test");
    await userEvent.type(
      screen.getByLabelText("Contraseña"),
      "Clave sintética de prueba",
    );
    await userEvent.click(screen.getByRole("button", { name: "Entrar" }));
    await screen.findByRole("heading", { name: "Inicio" });
    expect(login).toHaveBeenCalledWith({
      email: "persona@tfm.test",
      password: "Clave sintética de prueba",
      remember_me: remember,
    });
    expect(storage.mock.calls.every(([key]) => key === "bigic-theme")).toBe(
      true,
    );
    expect(document.cookie).toBe(cookie);
  },
);
