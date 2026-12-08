import { testConfiguration } from "./testConfiguration";
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  act,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./app/App";
import { api, type Me } from "./shared/api/accessClient";
import { authApi } from "./features/auth/api";
import { notificationsApi } from "./features/notifications/api";
import { accountsApi } from "./features/accounts/api";
import { accessRequestsApi } from "./features/accounts/accessRequestsApi";
import { catalogApi } from "./features/catalog/api";

import {
  organizationMe,
  organizationUser as user,
  organizationManagement as management,
} from "./features/accounts/organizationFixtures";
import { syntheticMaster } from "./features/masters/testFixtures";
const me: Me = {
  ...organizationMe,
  configuration: testConfiguration(organizationMe, [
    "profile",
    "security",
    "own_permissions",
    "users",
    "activity",
  ]),
  session: {
    idle_expires_at: new Date(Date.now() + 1800000).toISOString(),
    absolute_expires_at: new Date(Date.now() + 28800000).toISOString(),
  },
};
beforeEach(() => {
  vi.spyOn(accessRequestsApi, "list");
  vi.spyOn(accessRequestsApi, "options").mockResolvedValue({
    can_review_access_requests: false,
  });
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(authApi, "me").mockResolvedValue(me);
  vi.spyOn(authApi, "activity").mockResolvedValue(undefined);
  vi.spyOn(notificationsApi, "list").mockResolvedValue({
    count: 0,
    unread_count: 0,
    next: null,
    previous: null,
    results: [],
  });
  vi.spyOn(accountsApi, "users").mockResolvedValue({
    count: 1,
    next: null,
    previous: null,
    results: [user],
  });
  vi.spyOn(accountsApi, "summary").mockResolvedValue({
    total: 1,
    active: 1,
    inactive: 0,
    pending: 0,
  });
  vi.spyOn(accountsApi, "user").mockResolvedValue(user);
  vi.spyOn(accountsApi, "accessManagement").mockResolvedValue(management);
  vi.spyOn(catalogApi, "masters").mockResolvedValue({ results: [] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it("la fila propia conserva Mi perfil sin abrir permisos de terceros", async () => {
  vi.mocked(accountsApi.users).mockResolvedValue({
    count: 1,
    next: null,
    previous: null,
    results: [me.user],
  });
  history.replaceState(null, "", "/users");
  render(<App />);
  await screen.findByRole("heading", { name: "Usuarios" });
  await act(async () => {});
  const profile = await screen.findByRole("button", { name: "Mi perfil" });
  const row = profile.closest("tr")!;
  expect(
    within(row).queryByRole("button", {
      name: `Ver permisos de ${me.user.display_name}`,
    }),
  ).toBeNull();
  expect(accountsApi.accessManagement).not.toHaveBeenCalled();
});
it("Supervisor de equipo edita nombres sin controles de organización ni asignación", async () => {
  const teamMe: Me = {
    ...me,
    user: {
      ...me.user,
      area_memberships: [
        {
          area: { id: "area-a", code: "A", name: "Área sintética" },
          role: "supervisor",
        },
      ],
    },
    capabilities: me.capabilities
      .filter(
        (grant) =>
          grant.capability === "accounts.read" ||
          grant.capability === "accounts.update",
      )
      .map((grant) => ({
        ...grant,
        delegable: false,
        effective_scope: "team",
      })),
    configuration: {
      sections: ["profile", "security", "own_permissions", "users"],
      contexts: [
        {
          scope_id: "scope-a",
          area: { id: "area-a", code: "A", name: "Área sintética" },
          role: "supervisor",
          users_scope: "team",
          supervisor_id: null,
        },
      ],
      permission_groups: [
        {
          module: "configuration",
          scope_id: "scope-a",
          scope_name: "Área sintética",
          resource_id: null,
          resource_name: null,
          effective_scope: "team",
          capabilities: ["accounts.read", "accounts.update"],
        },
      ],
    },
  };
  vi.mocked(authApi.me).mockResolvedValue(teamMe);
  vi.mocked(accountsApi.user).mockResolvedValue({
    ...user,
    area_memberships: [
      {
        area: { id: "area-a", code: "A", name: "Área sintética" },
        role: "operator",
      },
    ],
  });
  const assignment = vi.spyOn(accountsApi, "teamAssignment");
  history.replaceState(null, "", "/users/target");
  render(<App />);
  await screen.findByRole("heading", { name: "Usuarios" });
  await act(async () => {});
  const detail = await screen.findByRole("dialog", {
    name: "Detalle de usuario",
  });
  await within(detail).findByRole("button", {
    name: "Editar datos personales",
  });
  expect(
    within(detail).queryByRole("button", { name: "Gestionar área y rol" }),
  ).toBeNull();
  expect(
    within(detail).queryByRole("button", {
      name: "Ayuda sobre roles y permisos",
    }),
  ).toBeNull();
  await userEvent.click(
    within(detail).getByRole("button", { name: "Editar datos personales" }),
  );
  expect(
    within(detail).queryByRole("button", { name: "Área y rol" }),
  ).toBeNull();
  expect(assignment).not.toHaveBeenCalled();
  expect(accountsApi.accessManagement).toHaveBeenCalledWith(
    "target",
    expect.any(AbortSignal),
  );
  expect(accessRequestsApi.list).not.toHaveBeenCalled();
});
it("el enlace legacy de responsabilidad conserva master/contexto sin saltar al directorio", async () => {
  const grant: Me["capabilities"][number] = {
    ...me.capabilities[0],
    id: "delegate",
    capability: "masters.delegate",
    resource_id: syntheticMaster.id,
    effective_scope: "resource",
  };
  const actor = {
    ...me,
    capabilities: [grant],
    configuration: testConfiguration({ ...me, capabilities: [grant] }),
  };
  vi.mocked(authApi.me).mockResolvedValue(actor);
  vi.mocked(catalogApi.masters).mockResolvedValue({
    results: [syntheticMaster],
  });
  history.replaceState(
    null,
    "",
    `/capabilities?master=${syntheticMaster.id}&context=qa`,
  );
  render(<App />);
  await screen.findByRole("button", { name: "Gestionar responsables" });
  expect((screen.getByLabelText("Maestra") as HTMLSelectElement).value).toBe(
    syntheticMaster.id,
  );
  expect(location.pathname).toBe("/masters/responsibilities");
  expect(new URLSearchParams(location.search).get("master")).toBe(
    syntheticMaster.id,
  );
  expect(new URLSearchParams(location.search).get("context")).toBe("qa");
  expect(accountsApi.users).not.toHaveBeenCalled();
});
it.each(["viewer", "operator", "administrator"] as const)(
  "la etiqueta %s sin sección efectiva no permite Usuarios ni solicita datos",
  async (role) => {
    vi.mocked(authApi.me).mockResolvedValue({
      ...me,
      capabilities: [],
      configuration: {
        sections: ["profile", "security", "own_permissions"],
        contexts: [
          {
            scope_id: "scope-a",
            area: { id: "area-a", code: "A", name: "Área sintética" },
            role,
            users_scope: "none",
            supervisor_id: null,
          },
        ],
        permission_groups: [],
      },
    });
    history.replaceState(null, "", "/users/authorized-id");
    render(<App />);
    await screen.findByText("No tienes permiso para consultar esta sección.");
    expect(accountsApi.users).not.toHaveBeenCalled();
    expect(accountsApi.summary).not.toHaveBeenCalled();
    expect(accountsApi.user).not.toHaveBeenCalled();
    expect(accountsApi.accessManagement).not.toHaveBeenCalled();
  },
);
it("abre permisos para la fila, filtra en servidor y conserva contexto al cerrar", async () => {
  history.replaceState(null, "", "/users?context=qa&master=master-a");
  render(<App />);
  await userEvent.click(
    await screen.findByRole("button", {
      name: `Permisos de ${user.display_name}`,
    }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Roles y permisos",
  });
  await within(dialog).findByRole("heading", { name: "Permisos por módulo" });
  expect(accountsApi.users).toHaveBeenCalledTimes(1);
  expect(accountsApi.accessManagement).toHaveBeenCalledTimes(1);
  expect(
    within(dialog).queryByLabelText("Persona que recibirá el permiso"),
  ).toBeNull();
  expect(within(dialog).queryByLabelText("Área principal")).toBeNull();
  expect(within(dialog).queryByLabelText("Motivo")).toBeNull();
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Cerrar usuario" }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(new URLSearchParams(location.search).get("context")).toBe("qa");
  expect(new URLSearchParams(location.search).get("master")).toBe("master-a");
  expect(new URLSearchParams(location.search).has("mode")).toBe(false);
});
it.each([true, false])(
  "consulta available_actions al pulsar eliminar y respeta archive=%s",
  async (allowed) => {
    vi.mocked(accountsApi.accessManagement).mockResolvedValue({
      ...management,
      available_actions: allowed ? ["archive"] : ["preview"],
    });
    const archive = vi.spyOn(accountsApi, "archive").mockResolvedValue({
      ...user,
      archived_at: "2026-10-16T12:00:00Z",
      status: "inactive",
    });
    history.replaceState(null, "", "/users");
    render(<App />);
    const remove = await screen.findByRole("button", {
      name: `Eliminar a ${user.display_name}`,
    });
    expect(accountsApi.accessManagement).not.toHaveBeenCalled();
    expect(remove.querySelector("svg")).toBeTruthy();
    await userEvent.click(remove);
    const dialog = await screen.findByRole("dialog", {
      name: "Eliminar usuario",
    });
    await waitFor(() =>
      expect(accountsApi.accessManagement).toHaveBeenCalledTimes(1),
    );
    if (!allowed) {
      await within(dialog).findByText(/No está autorizado eliminar/);
      expect(
        within(dialog).queryByLabelText("Motivo de eliminación"),
      ).toBeNull();
      expect(archive).not.toHaveBeenCalled();
    } else {
      expect(
        within(dialog).queryByLabelText("Motivo de eliminación"),
      ).toBeNull();
      await userEvent.click(within(dialog).getByRole("checkbox"));
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Eliminar usuario" }),
      );
      await waitFor(() =>
        expect(archive).toHaveBeenCalledWith(user.id, {
          expected_revision: management.revision,
        }),
      );
    }
  },
);
it("muestra responsabilidad real y bloquea eliminar sin inferirla del rol", async () => {
  vi.mocked(authApi.me).mockResolvedValue({
    ...me,
    capabilities: [
      ...me.capabilities,
      { ...me.capabilities[0], capability: "masters.read" },
    ],
  });
  vi.mocked(catalogApi.masters).mockResolvedValue({
    results: [
      {
        ...syntheticMaster,
        responsible: { id: user.id, display_name: user.display_name },
        responsibles: [{ id: user.id, display_name: user.display_name }],
      },
    ],
  });
  history.replaceState(null, "", "/users");
  render(<App />);
  await screen.findByRole("heading", { name: "Usuarios" });
  await act(async () => {});
  const responsibility = await screen.findByRole("button", {
    name: `Consultar maestras a cargo de ${user.display_name}`,
  });
  await waitFor(() =>
    expect(responsibility.textContent).toContain("1 maestra"),
  );
  await userEvent.click(responsibility);
  const responsibilities = await screen.findByRole("dialog", {
    name: `Maestras a cargo de ${user.display_name}`,
  });
  expect(within(responsibilities).getByText(syntheticMaster.name)).toBeTruthy();
  await userEvent.click(
    within(responsibilities).getByRole("button", {
      name: "Cerrar maestras a cargo",
    }),
  );
  expect(
    (
      screen.getByRole("button", {
        name: `Eliminar a ${user.display_name}`,
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(catalogApi.masters).toHaveBeenCalledTimes(2);
  expect(accountsApi.accessManagement).not.toHaveBeenCalled();
});
it("un rol administrador no crea responsabilidades y oculta editar/eliminar para cuenta propia o archivada", async () => {
  const administrator = {
    ...user,
    area_memberships: [
      {
        area: { id: "area-a", code: "A", name: "Área sintética" },
        role: "administrator" as const,
      },
    ],
  };
  vi.mocked(accountsApi.users).mockResolvedValue({
    count: 3,
    next: null,
    previous: null,
    results: [
      administrator,
      me.user,
      {
        ...user,
        id: "archived",
        display_name: "Archivada sintética",
        archived_at: "2026-10-16T12:00:00Z",
      },
    ],
  });
  history.replaceState(null, "", "/users");
  render(<App />);
  const remove = await screen.findByRole("button", {
    name: `Eliminar a ${user.display_name}`,
  });
  const rows = screen.getAllByRole("row");
  const target = remove.closest("tr")!;
  expect(within(target).getByText("Sin información consultable")).toBeTruthy();
  expect(
    (
      within(target).getByRole("button", {
        name: `Eliminar a ${user.display_name}`,
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
  for (const name of [me.user.display_name, "Archivada sintética"]) {
    const row = rows.find(
      (row) => within(row).queryByText(name) && row !== target,
    )!;
    expect(
      within(row).queryByRole("button", { name: `Editar a ${name}` }),
    ).toBeNull();
    expect(
      within(row).queryByRole("button", { name: `Eliminar a ${name}` }),
    ).toBeNull();
  }
  expect(catalogApi.masters).not.toHaveBeenCalled();
  expect(accountsApi.accessManagement).not.toHaveBeenCalled();
});
