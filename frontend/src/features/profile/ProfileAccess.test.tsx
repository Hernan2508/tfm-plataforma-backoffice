// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Me } from "../../shared/api/accessClient";
import { ProfileAccess } from "./ProfileAccess";
afterEach(cleanup);
it("busca acciones y maestras únicamente entre grupos propios y combina filtros de área y módulo", async () => {
  const me = identity();
  me.configuration.permission_groups = [
    {
      module: "masters",
      scope_id: "a",
      scope_name: "Área A",
      resource_id: "master-a",
      resource_name: "Catálogo Alfa",
      effective_scope: "resource",
      capabilities: ["masters.read", "masters.publish"],
    },
    {
      module: "masters",
      scope_id: "b",
      scope_name: "Área B",
      resource_id: "master-b",
      resource_name: "Catálogo Beta",
      effective_scope: "resource",
      capabilities: ["masters.read"],
    },
  ];
  render(<ProfileAccess me={me} />);
  await userEvent.type(
    screen.getByRole("searchbox", { name: "Buscar acción o maestra" }),
    "publicar",
  );
  expect(screen.getByText("Maestra: Catálogo Alfa")).toBeTruthy();
  expect(screen.queryByText("Maestra: Catálogo Beta")).toBeNull();
  await userEvent.clear(screen.getByRole("searchbox"));
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Filtrar por área" }),
    "b",
  );
  expect(screen.getByText("Maestra: Catálogo Beta")).toBeTruthy();
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Filtrar por módulo" }),
    "accounts.",
  );
  expect(
    screen.getByText(/No hay acciones autorizadas que coincidan/),
  ).toBeTruthy();
  expect(screen.getByText(/designación vigente como responsable/)).toBeTruthy();
});
function identity(): Me {
  return {
    user: {
      id: "actor",
      scope_id: "scope-a",
      display_name: "Actor",
      email: "actor@tfm.test",
      status: "active",
      created_at: "",
      updated_at: "",
    },
    session: { idle_expires_at: "", absolute_expires_at: "" },
    capabilities: [],
    configuration: {
      sections: ["profile", "security", "own_permissions"],
      contexts: [],
      permission_groups: [],
    },
  };
}
it("presenta grupos efectivos por recurso y acción, con delegabilidad por tupla y sin administración", async () => {
  const me = identity();
  me.configuration.permission_groups = [
    {
      module: "masters",
      scope_id: "scope-a",
      scope_name: "Área sintética",
      resource_id: "master-a",
      resource_name: "Matriz sintética A",
      effective_scope: "resource",
      capabilities: ["masters.read", "masters.edit"],
    },
    {
      module: "masters",
      scope_id: "scope-a",
      scope_name: "Área sintética",
      resource_id: "master-b",
      resource_name: "Matriz sintética B",
      effective_scope: "resource",
      capabilities: ["masters.read"],
    },
  ];
  me.capabilities = me.configuration.permission_groups.flatMap((group) =>
    group.capabilities.map((capability) => ({
      id: `${group.resource_id}:${capability}`,
      user_id: "actor",
      scope_id: group.scope_id,
      resource_id: group.resource_id,
      capability,
      delegable: capability === "masters.edit",
      effective_scope: group.effective_scope,
      granted_by: "actor",
      granted_by_display_name: "Otorgante autorizado sintético",
      granted_at: "",
    })),
  );
  const { container } = render(<ProfileAccess me={me} />);
  const trigger = screen.getByRole("button", {
    name: /Trabajo con maestras.*2 tipos de acción disponibles/,
  });
  await userEvent.click(trigger);
  const panel = document.getElementById(
    trigger.getAttribute("aria-controls")!,
  )!;
  expect(within(panel).getByText(/Matriz sintética A/)).toBeTruthy();
  expect(within(panel).getByText(/Matriz sintética B/)).toBeTruthy();
  expect(
    within(panel).getAllByText("Consultar datos de la maestra"),
  ).toHaveLength(2);
  expect(
    within(panel).getAllByText("Editar registros de la maestra"),
  ).toHaveLength(1);
  expect(
    within(panel).getAllByText(
      "Puedes asignar este permiso a otras personas dentro del alcance autorizado.",
    ),
  ).toHaveLength(1);
  await userEvent.click(within(panel).getAllByText("Datos de asignación")[0]);
  expect(
    within(panel).getAllByText("Otorgante autorizado sintético").length,
  ).toBeGreaterThan(0);
  expect(screen.queryByRole("link")).toBeNull();
  expect(
    Array.from(container.querySelectorAll(".profile-access-resource")).every(
      (node) => !/scope-a|master-a/.test(node.textContent ?? ""),
    ),
  ).toBe(true);
});
it("un ámbito team se describe como grupo asignado y nunca como área completa", async () => {
  const me = identity();
  me.configuration.permission_groups = [
    {
      module: "configuration",
      scope_id: "scope-a",
      scope_name: "Área sintética",
      resource_id: null,
      resource_name: null,
      effective_scope: "team",
      capabilities: ["accounts.read"],
    },
  ];
  render(<ProfileAccess me={me} />);
  await userEvent.click(
    screen.getByRole("button", { name: /Gestión de usuarios/ }),
  );
  expect(
    screen.getByText("Solo integrantes de tu grupo asignado"),
  ).toBeTruthy();
  expect(screen.queryByText(/área completa/)).toBeNull();
});
it("separa una misma función por área sin mezclar las acciones disponibles", async () => {
  const me = identity();
  me.configuration.contexts = [
    {
      scope_id: "scope-a",
      area: { id: "area-com", code: "COM", name: "Comercial" },
      role: "viewer",
      users_scope: "area",
      supervisor_id: null,
    },
    {
      scope_id: "scope-b",
      area: { id: "area-stc", code: "STC", name: "Soporte" },
      role: "operator",
      users_scope: "team",
      supervisor_id: null,
    },
  ];
  me.configuration.permission_groups = [
    {
      module: "configuration",
      scope_id: "scope-a",
      scope_name: "Área A",
      resource_id: null,
      resource_name: null,
      effective_scope: "area",
      capabilities: ["accounts.read"],
    },
    {
      module: "configuration",
      scope_id: "scope-b",
      scope_name: "Área B",
      resource_id: null,
      resource_name: null,
      effective_scope: "team",
      capabilities: ["accounts.update"],
    },
  ];
  render(<ProfileAccess me={me} />);
  const area = screen
    .getByRole("heading", { name: "Área: STC" })
    .closest("section")!;
  const trigger = within(area).getByRole("button", {
    name: /Gestión de usuarios/,
  });
  await userEvent.click(trigger);
  const panel = document.getElementById(
    trigger.getAttribute("aria-controls")!,
  )!;
  expect(within(panel).getByText("Editar nombres de usuarios")).toBeTruthy();
  expect(within(panel).queryByText("Ver usuarios")).toBeNull();
  expect(
    within(panel).getByText("Solo integrantes de tu grupo asignado"),
  ).toBeTruthy();
});
