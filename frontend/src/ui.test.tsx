import { workSummaryApi } from "./features/workspace/WorkSummary";
import { testConfiguration } from "./testConfiguration";
import { profileApi } from "./features/profile/api";
import { catalogApi } from "./features/catalog/api";
import { accountsApi } from "./features/accounts/api";
import { authApi } from "./features/auth/api";
import { notificationsApi } from "./features/notifications/api";
import { publicAccessRequestsApi } from "./features/auth/accessRequestsApi";
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api, ApiError, type Me, type User } from "./shared/api/accessClient";
import { App } from "./app/App";
import {
  captureLinkToken,
  clearLinkToken,
  getLinkToken,
} from "./features/auth/linkToken";
const account: User = {
  id: "user-a",
  display_name: "Usuario sintético",
  email: "usuario@tfm.test",
  scope_id: "scope-a",
  status: "active",
  created_at: "",
  updated_at: "",
};
function identity(capabilities: Me["capabilities"] = []): Me {
  return {
    user: account,
    capabilities,
    configuration: testConfiguration({ user: account, capabilities }, [
      "profile",
      "security",
      "own_permissions",
      ...(capabilities.some((grant) => grant.capability === "accounts.read")
        ? ["users" as const]
        : []),
      ...(capabilities.some((grant) => grant.capability === "audit.read")
        ? ["activity" as const]
        : []),
    ]),
    session: {
      idle_expires_at: new Date(Date.now() + 1800000).toISOString(),
      absolute_expires_at: new Date(Date.now() + 28800000).toISOString(),
    },
  };
}
function grant(
  capability: Me["capabilities"][number]["capability"],
  scope_id = "scope-a",
) {
  return {
    id: capability,
    capability,
    scope_id,
    user_id: account.id,
    resource_id: null,
    delegable: true,
    effective_scope: "area" as const,
    granted_by: "admin",
    granted_at: "",
  };
}
beforeEach(() => {
  localStorage.clear();
  vi.spyOn(workSummaryApi, "get").mockResolvedValue({
    readable_masters_total: 0,
    drafts: { total: 0, items: [] },
    imports: { total: 0, items: [] },
    recent_versions: { total: 0, items: [] },
  });
  vi.spyOn(notificationsApi, "list").mockResolvedValue({
    count: 0,
    unread_count: 0,
    next: null,
    previous: null,
    results: [],
  });
  localStorage.removeItem("bigic-theme");
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  history.replaceState(null, "", "/profile");
  vi.spyOn(authApi, "activity").mockResolvedValue(undefined);
  vi.spyOn(profileApi, "get").mockResolvedValue({
    id: account.id,
    display_name: account.display_name,
    first_name: "",
    last_name: "",
    email: account.email,
    photo_url: null,
    photo_updated_at: null,
    age: null,
    city: null,
    phone: null,
    extension: null,
    job_title: null,
    updated_at: "",
  });
  vi.spyOn(accountsApi, "summary").mockResolvedValue({
    total: 0,
    active: 0,
    pending: 0,
    inactive: 0,
  });
});
afterEach(() => {
  clearLinkToken();
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
describe("pantallas y límites de sesión", () => {
  it("retira el pie y restablece el scroll del contenido al navegar", async () => {
    history.replaceState(null, "", "/");
    vi.spyOn(authApi, "me").mockResolvedValue(identity());
    render(<App />);
    await screen.findByRole("heading", { name: "Inicio" });
    expect(screen.queryByRole("contentinfo")).toBeNull();
    expect(
      screen.queryByText("Desarrollado por el equipo de BIGIC"),
    ).toBeNull();
    const content = document.getElementById("content")!;
    content.scrollTop = 480;
    await userEvent.click(
      screen.getByRole("button", { name: `Menú de ${account.display_name}` }),
    );
    await userEvent.click(
      screen.getAllByRole("link", { name: "Mi perfil" })[0],
    );
    await screen.findByRole("heading", { name: "Mi perfil" });
    expect(content.scrollTop).toBe(0);
  });
  it.each([
    ["personal", "Maestra de Personal"],
    ["matriz-unica", "Matriz Única"],
    ["sla", "Matriz SLA"],
    ["backs-agrupados", "Matriz de Backs Agrupados"],
  ])(
    "presenta el borrador %s con la capacidad actual y sin operaciones ni registros",
    async (slug, title) => {
      history.replaceState(null, "", `/masters/drafts/${slug}`);
      vi.spyOn(authApi, "me").mockResolvedValue(
        identity([grant("masters.read")]),
      );
      const masters = vi
        .spyOn(catalogApi, "masters")
        .mockResolvedValue({ results: [] });
      render(<App />);
      await screen.findByRole("heading", { name: title });
      expect(document.querySelector(".card .badge")?.textContent).toBe(
        "Borrador",
      );
      expect(screen.queryByRole("table")).toBeNull();
      expect(
        screen.queryByRole("button", { name: /Importar|Editar|Publicar/ }),
      ).toBeNull();
      expect(masters).toHaveBeenCalledTimes(1);
    },
  );
  it("el menú superior muestra identidad real, enfoca perfil y vuelve al disparador con Escape y clic exterior", async () => {
    const me = identity();
    me.user = {
      ...me.user,
      area_memberships: [
        {
          area: {
            id: "area-stc",
            code: "STC",
            name: "Servicio técnico sintético",
          },
          role: "supervisor",
        },
      ],
    };
    vi.spyOn(authApi, "me").mockResolvedValue(me);
    render(<App />);
    await screen.findByRole("heading", { name: "Mi perfil" });
    const trigger = screen.getByRole("button", {
      name: `Menú de ${account.display_name}`,
    });
    await userEvent.click(trigger);
    const panel = screen.getByRole("dialog", { name: "Mi cuenta" });
    expect(panel.textContent).toContain(account.email);
    expect(panel.textContent).not.toContain("Rol:");
    expect(panel.textContent).toContain("Servicio técnico sintético");
    expect(panel.textContent).toContain("Supervisor");
    expect(document.activeElement).toBe(
      panel.querySelector('a[href="/profile"]'),
    );
    expect(document.querySelector(".workspace-sidebar .identity")).toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole("heading", { name: "Mi perfil" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await userEvent.click(trigger);
    await userEvent.click(
      screen
        .getByRole("dialog", { name: "Mi cuenta" })
        .querySelector('a[href="/profile"]')!,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it.each([
    "/masters/drafts",
    "/masters/drafts/personal",
    "/masters/drafts/matriz-unica",
    "/masters/drafts/sla",
    "/masters/drafts/backs-agrupados",
  ])(
    "deniega borradores sin facultades en %s sin consultar registros",
    async (path) => {
      history.replaceState(null, "", path);
      vi.spyOn(authApi, "me").mockResolvedValue(identity());
      const masters = vi.spyOn(catalogApi, "masters");
      render(<App />);
      await screen.findByText("No tienes permiso para consultar esta sección.");
      expect(screen.queryByText("Maestra de Personal")).toBeNull();
      expect(screen.queryByRole("table")).toBeNull();
      expect(masters).not.toHaveBeenCalled();
    },
  );

  it.each(["/etl", "/reports"])(
    "muestra Próximamente en %s sin simular procesos",
    async (path) => {
      history.replaceState(null, "", path);
      vi.spyOn(authApi, "me").mockResolvedValue(identity());
      render(<App />);
      await screen.findByText(
        "Próximamente podrás consultar las opciones disponibles en esta sección.",
      );
      expect(screen.queryByRole("table")).toBeNull();
      expect(
        screen.queryByRole("button", { name: /Ejecutar|Procesar|Exportar/ }),
      ).toBeNull();
    },
  );
  it("abre Inicio después del login y muestra solo accesos de capacidades vigentes", async () => {
    history.replaceState(null, "", "/login");
    vi.spyOn(authApi, "me").mockRejectedValue(
      new ApiError(403, "not_authenticated"),
    );
    vi.spyOn(authApi, "login").mockResolvedValue(
      identity([
        grant("accounts.read"),
        grant("accounts.create"),
        grant("capabilities.grant"),
      ]),
    );
    render(<App />);
    await screen.findByRole("heading", { name: "Inicia sesión" });
    await userEvent.type(screen.getByLabelText("Correo"), "usuario@tfm.test");
    await userEvent.type(
      screen.getByLabelText("Contraseña"),
      "contraseña sintética",
    );
    await userEvent.click(screen.getByRole("button", { name: "Entrar" }));
    await screen.findByRole("heading", { name: "Inicio" });
    expect(location.pathname).toBe("/");
    const nav = screen.getByRole("navigation", { name: "Principal" });
    expect(nav.querySelector('a[href="/"]')?.getAttribute("aria-current")).toBe(
      "page",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Configuración" }),
    );
    expect(nav.querySelector('a[href="/users"]')).toBeTruthy();
    expect(nav.querySelector('a[href="/capabilities"]')).toBeNull();
    expect(nav.querySelector('a[href="/audit"]')).toBeNull();
    expect(nav.querySelector('a[href="/docs"]')).toBeNull();
  });

  it("Inicio sin facultades conserva perfil y no promete módulos inexistentes", async () => {
    history.replaceState(null, "", "/");
    vi.spyOn(authApi, "me").mockResolvedValue(identity());
    render(<App />);
    await screen.findByRole("heading", { name: "Inicio" });
    expect(screen.getByText(`Hola, ${account.display_name}`)).toBeTruthy();
    for (const label of [
      "Usuarios",
      "Permisos",
      "Catálogo",
      "Actividad",
      "Documentación API",
    ])
      expect(screen.queryByRole("link", { name: label })).toBeNull();
    expect(document.querySelectorAll(".home-links a")).toHaveLength(3);
    expect(screen.queryByText(account.scope_id)).toBeNull();
  });

  it("abre bandeja vacía y devuelve foco al cerrar por Escape, exterior y botón", async () => {
    history.replaceState(null, "", "/");
    vi.spyOn(authApi, "me").mockResolvedValue(identity());
    render(<App />);
    await screen.findByRole("heading", { name: "Inicio" });
    const trigger = screen.getByRole("button", {
      name: "Notificaciones",
    });
    await userEvent.click(trigger);
    const close = screen.getByRole("button", { name: "Cerrar notificaciones" });
    expect(document.activeElement).toBe(close);
    expect(
      screen.getByRole("dialog", { name: "Notificaciones" }).textContent,
    ).toContain("No tienes notificaciones");
    expect(trigger.textContent).toBe("");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole("heading", { name: "Inicio" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await userEvent.click(trigger);
    await userEvent.click(
      screen.getByRole("button", { name: "Cerrar notificaciones" }),
    );
    expect(document.activeElement).toBe(trigger);
    await userEvent.click(trigger);
    act(() => api.onSessionLost("session_expired"));
    await screen.findByRole("heading", { name: "Inicia sesión" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Notificaciones" })).toBeNull();
    expect(screen.queryByText(`Hola, ${account.display_name}`)).toBeNull();
  });
  it.each(["/password-reset/confirm", "/invitations/accept"])(
    "consume un fragmento nuevo en %s sin recargar ni perder history.state",
    async (path) => {
      history.replaceState({ idx: 4, key: "synthetic-history" }, "", path);
      render(<App />);
      await screen.findByText(/El enlace no contiene/);
      let state: unknown;
      await act(async () => {
        window.location.hash = "token=synthetic-new-link";
        state = history.state;
      });
      await screen.findByRole("button", {
        name: path.includes("invitations")
          ? "Activar cuenta"
          : "Restablecer contraseña",
      });
      expect(location.hash).toBe("");
      expect(history.state).toEqual(state);
      expect(getLinkToken()).toBe("synthetic-new-link");
      await userEvent.click(
        screen.getByRole("link", { name: "Saltar al contenido" }),
      );
      expect(getLinkToken()).toBe("synthetic-new-link");
      expect(screen.getByLabelText("Nueva contraseña")).toBeTruthy();
      await act(async () => {
        window.location.hash = "token=synthetic-replacement";
      });
      await waitFor(() => expect(getLinkToken()).toBe("synthetic-replacement"));
      expect(location.hash).toBe("");
      await act(async () => {
        window.location.hash = "token=";
      });
      await screen.findByText(/El enlace no contiene/);
      expect(location.hash).toBe("");
      expect(getLinkToken()).toBe("");
      await userEvent.click(
        screen.getByRole("link", { name: "Volver al acceso" }),
      );
      expect(getLinkToken()).toBe("");
    },
  );
  it("abre documentación anónima sin anunciar una sesión previa caducada", async () => {
    history.replaceState(null, "", "/docs");
    vi.spyOn(authApi, "me").mockImplementation(async () => {
      api.onSessionLost("not_authenticated");
      throw new ApiError(403, "not_authenticated");
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          openapi: "3.1.0",
          info: { title: "Contrato sintético", version: "test" },
          paths: {},
        }),
        { status: 200 },
      ),
    );
    render(<App />);
    await screen.findByRole("heading", { name: "Documentación de la API" });
    expect(screen.queryByText(/Tu sesión terminó/)).toBeNull();
    expect(location.pathname).toBe("/docs");
  });
  it("abre Solicitar acceso sin crear una cuenta ni enviar automáticamente", async () => {
    history.replaceState(null, "", "/login");
    vi.spyOn(authApi, "me").mockRejectedValue(
      new ApiError(403, "not_authenticated"),
    );
    const create = vi.spyOn(accountsApi, "createUser");
    vi.spyOn(publicAccessRequestsApi, "options").mockResolvedValue({
      areas: [{ code: "COM", name: "Comercial" }],
    });
    const submit = vi.spyOn(publicAccessRequestsApi, "submit");
    render(<App />);
    await screen.findByRole("heading", { name: "Inicia sesión" });
    await userEvent.click(
      screen.getByRole("link", { name: "Solicitar acceso" }),
    );
    await screen.findByRole("heading", { name: "Solicitar acceso" });
    expect(screen.getByRole("textbox", { name: "Nombres" })).toBeTruthy();
    expect(submit).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("vincula validación de acceso en español con los campos y el foco del aviso", async () => {
    history.replaceState(null, "", "/login");
    vi.spyOn(authApi, "me").mockRejectedValue(
      new ApiError(403, "not_authenticated"),
    );
    const login = vi.spyOn(authApi, "login");
    render(<App />);
    await screen.findByRole("heading", { name: "Inicia sesión" });
    const email = screen.getByLabelText<HTMLInputElement>("Correo");
    expect(email.value).toBe("");
    expect(email.placeholder).toBe("correo@ejemplo.com");
    const button = screen.getByRole("button", { name: "Entrar" });
    button.focus();
    await userEvent.keyboard("{Enter}");
    expect(email.getAttribute("aria-invalid")).toBe("true");
    expect(email.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.activeElement?.contains(screen.getByRole("alert"))).toBe(
      true,
    );
    expect(login).not.toHaveBeenCalled();
    await userEvent.type(email, "mal-correo");
    await userEvent.click(button);
    expect(screen.getByText("Introduce un correo válido.")).toBeTruthy();
  });
  it.each([
    { start: 40, left: 1258.203125, right: 1498.484375, expected: 171.484375 },
    { start: 180, left: 300, right: 540, expected: 147 },
    { start: 40, left: 400, right: 640, expected: 40 },
  ])(
    "hace visible el detalle enfocado con scroll horizontal mínimo ($expected)",
    async (geometry) => {
      history.replaceState(null, "", "/users");
      vi.spyOn(authApi, "me").mockResolvedValue(
        identity([grant("accounts.read")]),
      );
      vi.spyOn(accountsApi, "users").mockResolvedValue({
        count: 1,
        next: null,
        previous: null,
        results: [account],
      });
      render(<App />);
      const detail = await screen.findByRole(
        "button",
        { name: `Ver detalle de ${account.display_name}` },
        { timeout: 3000 },
      );
      const region = screen.getByRole("region", {
        name: "Usuarios autorizados, con desplazamiento horizontal",
      });
      vi.spyOn(region, "getBoundingClientRect").mockReturnValue(
        new DOMRect(325, 0, 1050, 100),
      );
      vi.spyOn(detail, "getBoundingClientRect").mockImplementation(
        () =>
          new DOMRect(
            geometry.left - (region.scrollLeft - geometry.start),
            0,
            geometry.right - geometry.left,
            40,
          ),
      );
      Object.defineProperties(region, {
        clientWidth: { configurable: true, value: 1050 },
        scrollWidth: { configurable: true, value: 1264 },
      });
      region.scrollLeft = geometry.start;
      // Declare the scroll axis in this geometry fixture; jsdom does not lay out the imported stylesheets.
      region.style.overflowX = "auto";
      vi.mocked(window.scrollTo).mockClear();

      act(() => detail.focus());

      expect(document.activeElement).toBe(detail);
      expect(region.scrollLeft).toBeCloseTo(geometry.expected);
      expect(window.scrollTo).not.toHaveBeenCalled();
    },
  );
  it("redirige una entrada protegida anónima sin consultar datos privados", async () => {
    history.replaceState(null, "", "/users/other");
    vi.spyOn(authApi, "me").mockRejectedValue(
      new ApiError(403, "not_authenticated"),
    );
    const detail = vi.spyOn(accountsApi, "user");
    render(<App />);
    await screen.findByRole("heading", { name: "Inicia sesión" });
    expect(detail).not.toHaveBeenCalled();
    expect(location.pathname).toBe("/login");
  });
  it("muestra una página desconocida dentro de la sesión", async () => {
    history.replaceState(null, "", "/desconocida");
    vi.spyOn(authApi, "me").mockResolvedValue(identity());
    render(<App />);
    await screen.findByRole("heading", { name: "Página no encontrada" });
    expect(screen.getByRole("link", { name: "Ir a mi perfil" })).toBeTruthy();
  });
  it("navega atrás y adelante, y no recupera identidad desde historial tras salir", async () => {
    vi.spyOn(authApi, "me").mockResolvedValue(
      identity([grant("accounts.read")]),
    );
    vi.spyOn(accountsApi, "users").mockResolvedValue({
      count: 0,
      next: null,
      previous: null,
      results: [],
    });
    vi.spyOn(authApi, "logout").mockResolvedValue(undefined);
    render(<App />);
    await screen.findByRole("heading", { name: "Mi perfil" });
    await userEvent.click(screen.getByRole("link", { name: "Usuarios" }));
    await screen.findByRole("heading", { name: "Usuarios" });
    await act(async () => {
      history.back();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await screen.findByRole("heading", { name: "Mi perfil" });
    await act(async () => {
      history.forward();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await screen.findByRole("heading", { name: "Usuarios" });
    await userEvent.click(
      screen.getByRole("button", { name: `Menú de ${account.display_name}` }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Cerrar sesión" }),
    );
    await screen.findByRole("heading", { name: "Inicia sesión" });
    await act(async () => {
      history.back();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await screen.findByRole("heading", { name: "Inicia sesión" });
    expect(screen.queryByText(account.email)).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Principal" })).toBeNull();
  });
  it.each(["/password-reset/confirm", "/invitations/accept"])(
    "retira y limpia el enlace de %s al navegar y desmontar",
    async (path) => {
      history.replaceState(null, "", path + "#token=synthetic-test");
      captureLinkToken();
      const { unmount } = render(<App />);
      await screen.findByRole("button", {
        name: path.includes("invitations")
          ? "Activar cuenta"
          : "Restablecer contraseña",
      });
      expect(location.hash).toBe("");
      expect(getLinkToken()).toBe("synthetic-test");
      await userEvent.click(
        screen.getByRole("link", { name: "Volver al acceso" }),
      );
      expect(getLinkToken()).toBe("");
      unmount();
      expect(getLinkToken()).toBe("");
    },
  );
  it("permite mostrar la contraseña sin perder su valor ni enviar el formulario", async () => {
    history.replaceState(null, "", "/login");
    vi.spyOn(authApi, "me").mockRejectedValue(
      new ApiError(403, "not_authenticated"),
    );
    const login = vi.spyOn(authApi, "login");
    render(<App />);
    await screen.findByRole("heading", { name: "Inicia sesión" });
    const field = screen.getByLabelText("Contraseña") as HTMLInputElement;
    await userEvent.type(field, "valor sintético");
    await userEvent.click(
      screen.getByRole("button", { name: "Mostrar contraseña" }),
    );
    expect(field.type).toBe("text");
    expect(field.value).toBe("valor sintético");
    expect(login).not.toHaveBeenCalled();
  });
  it("conserva la edición al actualizar vencimiento sin cambiar facultades", async () => {
    history.replaceState(null, "", "/users/other");
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const original = identity([
      grant("accounts.read"),
      grant("accounts.update"),
    ]);
    const refreshed = {
      ...original,
      session: {
        ...original.session,
        idle_expires_at: new Date(Date.now() + 2000000).toISOString(),
      },
    };
    const meRequest = vi
      .spyOn(authApi, "me")
      .mockResolvedValueOnce(original)
      .mockResolvedValue(refreshed);
    const detail = vi
      .spyOn(accountsApi, "user")
      .mockResolvedValue({ ...account, id: "other" });
    render(<App />);
    await screen.findByRole("heading", { name: account.display_name });
    await userEvent.click(
      screen.getByRole("button", { name: "Editar datos personales" }),
    );
    const field = screen.getByLabelText("Nombres");
    await userEvent.clear(field);
    await userEvent.type(field, "Nombre en edición");
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(meRequest).toHaveBeenCalledTimes(2));
    expect((screen.getByLabelText("Nombres") as HTMLInputElement).value).toBe(
      "Nombre en edición",
    );
    expect(detail).toHaveBeenCalledOnce();
  });
  it("entrada anónima inicial no anuncia una sesión caducada", async () => {
    history.replaceState(null, "", "/");
    vi.spyOn(authApi, "me").mockImplementation(async () => {
      api.onSessionLost("not_authenticated");
      throw new ApiError(403, "not_authenticated");
    });
    render(<App />);
    await screen.findByRole("heading", { name: "Inicia sesión" });
    expect(screen.queryByText(/Tu sesión terminó/)).toBeNull();
  });
  it("mantiene perfil y salida para una cuenta sin facultades, sin catálogos ajenos", async () => {
    vi.spyOn(authApi, "me").mockResolvedValue(identity());
    render(<App />);
    await screen.findByRole("heading", { name: "Mi perfil" });
    expect(screen.queryByRole("link", { name: "Usuarios" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Catálogo" })).toBeNull();
    expect(
      screen.getByRole("button", { name: `Menú de ${account.display_name}` }),
    ).toBeTruthy();
  });
  it("conserva la recuperación anónima aunque /me deniegue sesión", async () => {
    history.replaceState(null, "", "/password-reset");
    vi.spyOn(authApi, "me").mockImplementation(async () => {
      api.onSessionLost();
      throw new ApiError(403, "not_authenticated");
    });
    render(<App />);
    await screen.findByRole("heading", { name: "Recupera tu contraseña" });
    expect(location.pathname).toBe("/password-reset");
  });
  it("muestra respuesta uniforme al solicitar recuperación", async () => {
    history.replaceState(null, "", "/password-reset");
    vi.spyOn(authApi, "me").mockRejectedValue(
      new ApiError(403, "not_authenticated"),
    );
    const request = vi
      .spyOn(authApi, "resetRequest")
      .mockResolvedValue(undefined);
    render(<App />);
    await screen.findByRole("heading", { name: "Recupera tu contraseña" });
    await userEvent.type(
      screen.getByLabelText("Correo"),
      "inexistente@tfm.test",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Solicitar enlace" }),
    );
    await screen.findByText(/Si la cuenta puede recuperar el acceso/);
    expect(request).toHaveBeenCalledWith({ email: "inexistente@tfm.test" });
  });
  it("impide enviar contraseña nueva no coincidente", async () => {
    history.replaceState(null, "", "/security");
    vi.spyOn(authApi, "me").mockResolvedValue(identity());
    vi.spyOn(authApi, "passwordPolicy").mockResolvedValue({
      min_length: 15,
      max_length: 128,
      required_classes: ["uppercase", "digit", "special"],
    });
    vi.spyOn(profileApi, "sessions").mockResolvedValue({
      count: 0,
      next: null,
      previous: null,
      results: [],
    });
    vi.spyOn(profileApi, "securityEvents").mockResolvedValue({
      count: 0,
      next: null,
      previous: null,
      results: [],
    });
    const change = vi
      .spyOn(profileApi, "passwordChange")
      .mockResolvedValue(undefined);
    render(<App />);
    await screen.findByRole("heading", { name: "Seguridad" });
    await userEvent.type(
      screen.getByLabelText("Contraseña actual"),
      "actual sintética",
    );
    await userEvent.type(
      screen.getByLabelText("Nueva contraseña"),
      "Nueva contraseña de prueba 1!",
    );
    await userEvent.type(
      screen.getByLabelText("Confirmar nueva contraseña"),
      "Otra contraseña de prueba 2!",
    );
    const submit = screen.getByRole("button", { name: "Cambiar contraseña" });
    for (let attempt = 0; attempt < 2; attempt++) {
      submit.focus();
      await userEvent.keyboard("{Enter}");
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain("no coinciden");
      expect(document.activeElement?.contains(alert)).toBe(true);
    }
    expect(change).not.toHaveBeenCalled();
  });
  it("oculta acciones administrativas cuando la cuenta pertenece a otro ámbito", async () => {
    history.replaceState(null, "", "/users/other");
    vi.spyOn(authApi, "me").mockResolvedValue(
      identity([
        grant("accounts.read"),
        grant("accounts.update"),
        grant("accounts.deactivate"),
      ]),
    );
    vi.spyOn(accountsApi, "user").mockResolvedValue({
      ...account,
      id: "other",
      scope_id: "scope-b",
    });
    render(<App />);
    await screen.findByRole("heading", { name: "Usuario sintético" });
    expect(screen.queryByRole("button", { name: "Guardar nombre" })).toBeNull();
    expect(screen.queryByText("Desactivar usuario")).toBeNull();
  });
  it("retira los datos de identidad al perder sesión", async () => {
    vi.spyOn(authApi, "me").mockResolvedValue(identity());
    render(<App />);
    await screen.findByRole("heading", { name: "Mi perfil" });
    act(() => api.onSessionLost());
    await screen.findByRole("heading", { name: "Inicia sesión" });
    expect(screen.queryByText(account.email)).toBeNull();
    expect(screen.queryByText(account.display_name)).toBeNull();
  });
  it("logout espera invalidación en servidor y retira identidad al completarse", async () => {
    vi.spyOn(authApi, "me").mockResolvedValue(identity());
    const logout = vi.spyOn(authApi, "logout").mockResolvedValue(undefined);
    render(<App />);
    await screen.findByRole("heading", { name: "Mi perfil" });
    await userEvent.click(
      screen.getByRole("button", { name: `Menú de ${account.display_name}` }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Cerrar sesión" }),
    );
    await screen.findByRole("heading", { name: "Inicia sesión" });
    expect(logout).toHaveBeenCalledOnce();
    expect(screen.queryByText(account.email)).toBeNull();
  });
  it("GET de carga no genera actividad automática", async () => {
    vi.spyOn(authApi, "me").mockResolvedValue(identity());
    const activity = vi.mocked(authApi.activity);
    render(<App />);
    await screen.findByRole("heading", { name: "Mi perfil" });
    fireEvent.keyDown(document, { key: "Tab" });
    await waitFor(() => expect(activity).not.toHaveBeenCalled());
  });
});
