// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { AccountsTable } from "./AccountsTable";
import { organizationMe, organizationUser } from "./organizationFixtures";
import userEvent from "@testing-library/user-event";
import { accountsApi } from "./api";
const fullAdmin = {
  ...organizationMe,
  capabilities: [
    ...organizationMe.capabilities,
    {
      ...organizationMe.capabilities[0],
      id: "create",
      capability: "accounts.create" as const,
    },
  ],
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});
it("combina cada pertenencia y conserva preferencias ajenas al sustituir área/rol antiguos", async () => {
  const props = {
    me: fullAdmin,
    users: [
      {
        ...organizationUser,
        area_memberships: [
          {
            area: { id: "com", code: "COM", name: "Comercial" },
            role: "administrator" as const,
          },
          {
            area: { id: "stc", code: "STC", name: "Soporte" },
            role: "viewer" as const,
          },
        ],
      },
    ],
    busy: false,
    permissions: true,
    onOpen: vi.fn(),
    onProfile: vi.fn(),
  };
  const first = render(<AccountsTable {...props} />);
  await userEvent.click(screen.getByText("Columnas de usuarios"));
  await userEvent.click(screen.getByRole("checkbox", { name: "Estado" }));
  const key = Object.keys(localStorage).find((key) =>
    key.startsWith("bigic.table.v1:"),
  )!;
  const saved = JSON.parse(localStorage.getItem(key)!);
  localStorage.setItem(
    key,
    JSON.stringify({
      ...saved,
      widths: { ...saved.widths, identity: 320, area: 170, role: 170 },
      hidden: ["area", "role", "status"],
    }),
  );
  first.unmount();
  render(<AccountsTable {...props} />);
  expect(screen.getByRole("columnheader", { name: "Área y rol" })).toBeTruthy();
  expect(screen.queryByRole("columnheader", { name: "Estado" })).toBeNull();
  expect(
    (screen.getByRole("columnheader", { name: "Identidad" }) as HTMLElement)
      .style.width,
  ).toBe("320px");
  const assignments = screen.getByRole("list", { name: "Áreas y roles" });
  const entries = within(assignments).getAllByRole("listitem");
  expect(entries.map((entry) => entry.textContent)).toEqual([
    "COM·Administrador",
    "STC·Visor",
  ]);
});
it("guarda sólo densidad segura de Usuarios, separa cuentas y soporta storage no disponible", async () => {
  const props = {
    me: fullAdmin,
    users: [organizationUser],
    busy: false,
    permissions: true,
    onOpen: vi.fn(),
    onProfile: vi.fn(),
  };
  const result = render(<AccountsTable {...props} />);
  const select = screen.getByLabelText(
    "Densidad de filas",
  ) as HTMLSelectElement;
  expect(select.value).toBe("comfortable");
  await userEvent.selectOptions(select, "compact");
  const key = `bigic.table-density.v1:${encodeURIComponent(fullAdmin.user.id)}:users`;
  expect(localStorage.getItem(key)).toBe("compact");
  result.rerender(
    <AccountsTable
      {...props}
      me={{ ...fullAdmin, user: { ...fullAdmin.user, id: "other-actor" } }}
    />,
  );
  expect(
    (screen.getByLabelText("Densidad de filas") as HTMLSelectElement).value,
  ).toBe("comfortable");
  result.rerender(<AccountsTable {...props} />);
  expect(
    (screen.getByLabelText("Densidad de filas") as HTMLSelectElement).value,
  ).toBe("compact");
  result.unmount();
  localStorage.setItem(key, "unexpected");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("unavailable");
  });
  render(<AccountsTable {...props} />);
  expect(
    (screen.getByLabelText("Densidad de filas") as HTMLSelectElement).value,
  ).toBe("comfortable");
  await userEvent.selectOptions(
    screen.getByLabelText("Densidad de filas"),
    "compact",
  );
  expect(
    (screen.getByLabelText("Densidad de filas") as HTMLSelectElement).value,
  ).toBe("compact");
});
it("solo la administración del área consulta supervisores y retira la acción y los datos al pasar a Supervisor", async () => {
  const load = vi.spyOn(accountsApi, "teamAssignment").mockResolvedValue({
    user_id: organizationUser.id,
    revision: 1,
    scope_id: organizationUser.scope_id,
    area: { id: "area-a", code: "A", name: "Área sintética" },
    current_assignment: {
      id: "assignment",
      area_id: "area-a",
      supervisor_id: "supervisor",
      member_id: organizationUser.id,
      started_at: "2026-10-18T10:00:00Z",
    },
    eligible_supervisors: [
      { id: "supervisor", display_name: "Supervisor registrado" },
    ],
    available_actions: [],
  });
  const props = {
    users: [organizationUser],
    busy: false,
    permissions: false,
    onOpen: vi.fn(),
    onProfile: vi.fn(),
  };
  const view = render(<AccountsTable {...props} me={fullAdmin} />, {
    wrapper: MemoryRouter,
  });
  await userEvent.click(
    screen.getByRole("button", {
      name: `Consultar equipo y supervisor de ${organizationUser.display_name}`,
    }),
  );
  await screen.findByText(/Supervisor registrado/);
  expect(load).toHaveBeenCalledOnce();
  const supervisor = {
    ...fullAdmin,
    configuration: {
      ...organizationMe.configuration,
      contexts: organizationMe.configuration.contexts.map((context) => ({
        ...context,
        role: "supervisor" as const,
        users_scope: "team" as const,
      })),
    },
  };
  view.rerender(<AccountsTable {...props} me={supervisor} />);
  expect(
    screen.queryByRole("button", { name: /Consultar equipo y supervisor/ }),
  ).toBeNull();
  expect(screen.queryByText(/Supervisor registrado/)).toBeNull();
  expect(screen.getByText(/requiere administración del área/)).toBeTruthy();
  expect(load).toHaveBeenCalledOnce();
  view.rerender(
    <AccountsTable {...props} me={{ ...supervisor, user: organizationUser }} />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Ver mi perfil" }));
  expect(props.onProfile).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledOnce();
});
it("no ofrece la consulta a Admin limitado, con delegabilidad incompleta, de otra área o sin actualización", () => {
  const load = vi.spyOn(accountsApi, "teamAssignment");
  const props = {
    users: [organizationUser],
    busy: false,
    permissions: false,
    onOpen: vi.fn(),
    onProfile: vi.fn(),
  };
  const otherArea = {
    ...fullAdmin,
    configuration: {
      ...organizationMe.configuration,
      contexts: organizationMe.configuration.contexts.map((context) => ({
        ...context,
        scope_id: "other-scope",
      })),
    },
  };
  const view = render(<AccountsTable {...props} me={otherArea} />);
  expect(
    screen.queryByRole("button", { name: /Consultar equipo y supervisor/ }),
  ).toBeNull();
  for (const capabilities of [
    fullAdmin.capabilities.filter(
      (grant) => grant.capability !== "accounts.create",
    ),
    fullAdmin.capabilities.map((grant) =>
      grant.capability === "capabilities.grant"
        ? { ...grant, delegable: false }
        : grant,
    ),
    fullAdmin.capabilities.filter(
      (grant) => grant.capability !== "accounts.update",
    ),
  ]) {
    view.rerender(
      <AccountsTable {...props} me={{ ...fullAdmin, capabilities }} />,
    );
    expect(
      screen.queryByRole("button", { name: /Consultar equipo y supervisor/ }),
    ).toBeNull();
  }
  expect(load).not.toHaveBeenCalled();
});
it("responsable no singular conserva bloqueo de baja y acciones sin texto visible", () => {
  const user = {
    ...organizationUser,
    id: "member",
    display_name: "Persona asignada",
    email: "member@tfm.test",
  };
  render(
    <MemoryRouter>
      <AccountsTable
        users={[user]}
        me={organizationMe}
        busy={false}
        permissions={false}
        onOpen={vi.fn()}
        onProfile={vi.fn()}
        responsibilities={{
          masters: [
            {
              id: "master",
              scope_id: user.scope_id,
              name: "Maestra sintética",
              synthetic: true,
              kind: "matriz_unica",
              capabilities: [],
              available_operations: [],
              responsible: { id: "other", display_name: "Otra persona" },
              responsibles: [
                { id: "other", display_name: "Otra persona" },
                { id: user.id, display_name: user.display_name },
              ],
            },
          ],
          available: true,
          busy: false,
          error: "",
          reload: vi.fn(),
        }}
      />
    </MemoryRouter>,
  );
  const remove = screen.getByRole("button", {
    name: "Eliminar a Persona asignada",
  });
  expect(remove.matches(":disabled")).toBe(true);
  expect(remove.textContent).toBe("");
  const row = screen
    .getByRole("cell", { name: /Persona asignada.*member@tfm.test/ })
    .closest("tr")!;
  expect(
    within(row).getByRole("button", {
      name: "Consultar maestras a cargo de Persona asignada",
    }).textContent,
  ).toBe("1 maestra");
  expect(within(row).queryByText("Maestra sintética")).toBeNull();
  expect(
    screen.getByRole("list", { name: "Leyenda de acciones" }),
  ).toBeTruthy();
});
it("inserta actividad azul antes de eliminar y también permite consultar la fila propia autorizada", async () => {
  const me = {
    ...organizationMe,
    user: { ...organizationMe.user, display_name: "Cuenta propia sintética" },
    configuration: {
      ...organizationMe.configuration,
      permission_groups: organizationMe.configuration.permission_groups.map(
        (group) => ({
          ...group,
          capabilities: [...group.capabilities, "audit.read" as const],
        }),
      ),
    },
    capabilities: [
      ...organizationMe.capabilities,
      {
        ...organizationMe.capabilities[0],
        id: "audit",
        capability: "audit.read" as const,
      },
    ],
  };
  const onActivity = vi.fn();
  render(
    <AccountsTable
      users={[organizationUser, me.user]}
      me={me}
      busy={false}
      permissions
      onOpen={vi.fn()}
      onProfile={vi.fn()}
      onActivity={onActivity}
    />,
    { wrapper: MemoryRouter },
  );
  const activity = screen.getByRole("button", {
    name: `Actividad de ${organizationUser.display_name}`,
  });
  const row = activity.closest("tr")!;
  expect(
    within(row)
      .getAllByRole("button")
      .filter((button) => button.classList.contains("table-icon-action"))
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual([
    `Ver detalle de ${organizationUser.display_name}`,
    `Permisos de ${organizationUser.display_name}`,
    `Actividad de ${organizationUser.display_name}`,
    `Eliminar a ${organizationUser.display_name}`,
  ]);
  expect(activity.classList.contains("action-tone-view")).toBe(true);
  expect(activity.textContent).toBe("");
  await userEvent.click(activity);
  expect(onActivity).toHaveBeenCalledWith(organizationUser);
  const ownRow = screen
    .getAllByRole("row")
    .find((item) => item.querySelector('[aria-label="Mi perfil"]'))!;
  expect(
    within(ownRow).getByRole("button", {
      name: `Actividad de ${me.user.display_name}`,
    }),
  ).toBeTruthy();
});
it("la fila propia consulta mis permisos por ruta sin abrir edición", async () => {
  const onOpen = vi.fn();
  render(
    <MemoryRouter>
      <Routes>
        <Route
          path="/"
          element={
            <AccountsTable
              users={[organizationMe.user, organizationUser]}
              me={organizationMe}
              busy={false}
              permissions
              onOpen={onOpen}
              onProfile={vi.fn()}
            />
          }
        />
        <Route path="/permissions" element={<h1>Mis permisos</h1>} />
      </Routes>
    </MemoryRouter>,
  );
  const link = screen.getByRole("link", { name: "Ver mis permisos" });
  expect(link.getAttribute("href")).toBe("/permissions");
  const ownRow = within(link.closest("tr")!);
  expect(ownRow.queryByRole("button", { name: /^Permisos de/ })).toBeNull();
  await userEvent.click(link);
  expect(screen.getByRole("heading", { name: "Mis permisos" })).toBeTruthy();
  expect(onOpen).not.toHaveBeenCalled();
});
it("actividad exige sección y permiso de auditoría del área real; resuelve multiárea y conserva el fallback legado", () => {
  const audit = {
    ...organizationMe.capabilities[0],
    id: "audit",
    capability: "audit.read" as const,
  };
  const allowed = {
    ...organizationMe,
    configuration: {
      ...organizationMe.configuration,
      permission_groups: organizationMe.configuration.permission_groups.map(
        (group) => ({
          ...group,
          capabilities: [...group.capabilities, "audit.read" as const],
        }),
      ),
    },
    capabilities: [...organizationMe.capabilities, audit],
  };
  const props = {
    users: [{ ...organizationUser, scope_id: "primary-other-scope" }],
    busy: false,
    permissions: false,
    onOpen: vi.fn(),
    onProfile: vi.fn(),
    onActivity: vi.fn(),
  };
  const view = render(<AccountsTable {...props} me={allowed} />);
  expect(screen.getByRole("button", { name: /^Actividad de/ })).toBeTruthy();
  for (const me of [
    organizationMe,
    {
      ...allowed,
      configuration: { ...allowed.configuration, permission_groups: [] },
    },
    {
      ...allowed,
      configuration: {
        ...allowed.configuration,
        sections: allowed.configuration.sections.filter(
          (section) => section !== "activity",
        ),
      },
    },
    {
      ...allowed,
      capabilities: [
        ...organizationMe.capabilities,
        { ...audit, scope_id: "unrelated-scope" },
      ],
    },
    {
      ...allowed,
      capabilities: [
        ...organizationMe.capabilities,
        { ...audit, resource_id: "single-resource" },
      ],
    },
    {
      ...organizationMe,
      configuration: {
        ...organizationMe.configuration,
        contexts: organizationMe.configuration.contexts.map((context) => ({
          ...context,
          role: "supervisor" as const,
          users_scope: "team" as const,
        })),
      },
    },
  ]) {
    view.rerender(<AccountsTable {...props} me={me} />);
    expect(screen.queryByRole("button", { name: /^Actividad de/ })).toBeNull();
  }
  view.rerender(
    <AccountsTable
      {...props}
      users={[{ ...organizationUser, area_memberships: [] }]}
      me={allowed}
    />,
  );
  expect(screen.getByRole("button", { name: /^Actividad de/ })).toBeTruthy();
});
it("el catálogo incompleto sigue bloqueando Eliminar aunque no haya asignaciones conocidas", () => {
  render(
    <AccountsTable
      users={[organizationUser]}
      me={organizationMe}
      busy={false}
      permissions={false}
      onOpen={vi.fn()}
      onProfile={vi.fn()}
      responsibilities={{
        masters: [
          {
            id: "incomplete",
            scope_id: organizationUser.scope_id,
            name: "Maestra no resuelta",
            synthetic: true,
            kind: "matriz_unica",
            capabilities: [],
            available_operations: [],
          },
        ],
        available: true,
        busy: false,
        error: "",
        reload: vi.fn(),
      }}
    />,
  );
  expect(
    screen
      .getByRole("button", {
        name: `Eliminar a ${organizationUser.display_name}`,
      })
      .matches(":disabled"),
  ).toBe(true);
  expect(
    screen.getByRole("button", {
      name: `Consultar maestras a cargo de ${organizationUser.display_name}`,
    }).textContent,
  ).toBe("0 conocidas");
});
