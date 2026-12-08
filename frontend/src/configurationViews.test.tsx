// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./app/App";
import { authApi } from "./features/auth/api";
import { profileApi } from "./features/profile/api";
import { accountsApi } from "./features/accounts/api";
import { catalogApi } from "./features/catalog/api";
import { notificationsApi } from "./features/notifications/api";
import { syntheticProfile } from "./features/profile/testFixtures";
import { api, type Me } from "./shared/api/accessClient";
import { auditApi } from "./features/audit/api";
const me: Me = {
  user: {
    ...syntheticProfile,
    scope_id: "scope-a",
    status: "active",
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
    idle_expires_at: new Date(Date.now() + 1800000).toISOString(),
    absolute_expires_at: new Date(Date.now() + 28800000).toISOString(),
  },
};
beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(authApi, "me").mockResolvedValue(me);
  vi.spyOn(authApi, "activity").mockResolvedValue(undefined);
  vi.spyOn(profileApi, "get").mockResolvedValue(syntheticProfile);
  vi.spyOn(notificationsApi, "list").mockResolvedValue({
    count: 0,
    unread_count: 0,
    next: null,
    previous: null,
    results: [],
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it.each(["viewer", "operator", "supervisor", "administrator"] as const)(
  "Configura las secciones efectivas para %s sin inferir autoridad por etiqueta",
  async (role) => {
    const administrator = role === "administrator";
    const supervisor = role === "supervisor";
    const capabilities: Me["capabilities"] =
      administrator || supervisor
        ? [
            {
              id: "directory",
              user_id: me.user.id,
              capability: "accounts.read",
              scope_id: "scope-a",
              resource_id: null,
              delegable: administrator,
              granted_by: me.user.id,
              granted_at: "",
              effective_scope: administrator ? "area" : "team",
            },
          ]
        : [];
    if (administrator)
      capabilities.push({
        ...capabilities[0],
        id: "audit",
        capability: "audit.read",
      });
    const sections: Me["configuration"]["sections"] = [
      "profile",
      "security",
      "own_permissions",
      ...(administrator || supervisor ? ["users" as const] : []),
      ...(administrator ? ["activity" as const] : []),
    ];
    vi.mocked(authApi.me).mockResolvedValue({
      ...me,
      capabilities,
      configuration: {
        sections,
        contexts: [
          {
            scope_id: "scope-a",
            area: { id: "area-a", code: "A", name: "Área sintética" },
            role,
            users_scope: administrator ? "area" : supervisor ? "team" : "none",
            supervisor_id: null,
          },
        ],
        permission_groups: capabilities.length
          ? [
              {
                module: "configuration",
                scope_id: "scope-a",
                scope_name: "Área sintética",
                resource_id: null,
                resource_name: null,
                effective_scope: administrator ? "area" : "team",
                capabilities: capabilities.map((grant) => grant.capability),
              },
            ]
          : [],
      },
    });
    history.replaceState(null, "", "/security");
    render(<App />);
    await screen.findByRole("heading", { name: "Seguridad" });
    const nav = within(screen.getByRole("navigation", { name: "Principal" }));
    for (const label of ["Mi perfil", "Seguridad", "Permisos"])
      expect(nav.getByRole("link", { name: label })).toBeTruthy();
    expect(!!nav.queryByRole("link", { name: "Usuarios" })).toBe(
      administrator || supervisor,
    );
    expect(!!nav.queryByRole("link", { name: "Actividad" })).toBe(
      administrator,
    );
  },
);
it("una ruta directa de Actividad sin sección efectiva no dispara consultas", async () => {
  const events = vi.spyOn(auditApi, "events");
  const summary = vi.spyOn(auditApi, "summary");
  history.replaceState(null, "", "/audit");
  render(<App />);
  await screen.findByText("No tienes permiso para consultar esta sección.");
  expect(events).not.toHaveBeenCalled();
  expect(summary).not.toHaveBeenCalled();
});
it("separa datos/foto, seguridad y permisos propios sin consultar directorios ni cargar perfil en otras vistas", async () => {
  const users = vi.spyOn(accountsApi, "users");
  history.replaceState(null, "", "/security");
  render(<App />);
  await screen.findByRole("heading", { name: "Seguridad" });
  expect(
    screen.getByRole("heading", { name: "Sesiones activas" }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("heading", { name: "Datos personales" }),
  ).toBeNull();
  expect(profileApi.get).not.toHaveBeenCalled();
  const nav = within(screen.getByRole("navigation", { name: "Principal" }));
  await userEvent.click(nav.getByRole("link", { name: "Permisos" }));
  await screen.findByRole("heading", { name: "Mis permisos y accesos" });
  expect(screen.getByText("Sin área asignada")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Cambiar contraseña" }),
  ).toBeNull();
  expect(users).not.toHaveBeenCalled();
  expect(profileApi.get).not.toHaveBeenCalled();
  await userEvent.click(nav.getByRole("link", { name: "Mi perfil" }));
  await screen.findByRole("heading", { name: "Datos personales" });
  expect(profileApi.get).toHaveBeenCalledTimes(1);
  expect(
    screen.queryByRole("heading", { name: "Seguridad de acceso" }),
  ).toBeNull();
});
it("los permisos propios resuelven recursos autorizados y no ofrecen administración de terceros", async () => {
  vi.mocked(authApi.me).mockResolvedValue({
    ...me,
    capabilities: [
      {
        id: "read",
        user_id: me.user.id,
        capability: "masters.read",
        scope_id: "scope-a",
        resource_id: "master-a",
        delegable: false,
        effective_scope: "resource",
        granted_by: me.user.id,
        granted_at: "",
      },
    ],
    configuration: {
      ...me.configuration,
      permission_groups: [
        {
          module: "masters",
          effective_scope: "resource",
          scope_id: "scope-a",
          scope_name: "Área sintética",
          resource_id: "master-a",
          resource_name: "Maestra sintética autorizada",
          capabilities: ["masters.read"],
        },
      ],
    },
  });
  const catalog = vi.spyOn(catalogApi, "masters").mockResolvedValue({
    results: [
      {
        id: "master-a",
        scope_id: "scope-a",
        name: "Maestra sintética autorizada",
        synthetic: true,
        capabilities: ["masters.read"],
        available_operations: ["masters.read"],
      },
    ],
  });
  const users = vi.spyOn(accountsApi, "users");
  history.replaceState(null, "", "/permissions");
  render(<App />);
  await userEvent.click(
    await screen.findByRole("button", {
      name: /Trabajo con maestras.*1 tipo de acción disponible/,
    }),
  );
  await screen.findByText(/Maestra sintética autorizada/);
  // La navegación ya consulta una vez el catálogo autorizado para resolver sus destinos.
  expect(catalog).toHaveBeenCalledOnce();
  expect(users).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("link", { name: "Consultar mis accesos" }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: "Asignar permiso" })).toBeNull();
});

it("presenta cada área y rol en un único chip sin convertir el rol en permisos", async () => {
  vi.mocked(authApi.me).mockResolvedValue({
    ...me,
    configuration: {
      ...me.configuration,
      contexts: ["COM", "STC"].map((code) => ({
        scope_id: `scope-${code}`,
        area: { id: `area-${code}`, code, name: `Área ${code}` },
        role: "administrator",
        users_scope: "area",
        supervisor_id: null,
      })),
    },
  });
  history.replaceState(null, "", "/permissions");
  render(<App />);
  const list = await screen.findByRole("list", { name: "Mis áreas y roles" });
  expect(
    within(list)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["COM · Administrador", "STC · Administrador"]);
  expect(screen.queryByRole("button", { name: "Asignar permiso" })).toBeNull();
  expect(screen.queryByText("Sin área asignada")).toBeNull();
});
