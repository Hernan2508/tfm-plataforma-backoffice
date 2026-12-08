// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AccessPermissionChoices } from "./AccessPermissionChoices";
import {
  InvitationAreaAccess,
  type InvitationAssignment,
} from "./InvitationAreaAccess";
import type { AccessPermission } from "./organizationModel";
import { organizationManagement } from "./organizationFixtures";

afterEach(cleanup);

const options: AccessPermission[] = [
  { capability: "accounts.read", resource_id: null, delegable: true },
  { capability: "accounts.create", resource_id: null, delegable: true },
  { capability: "masters.read", resource_id: "matrix-a", delegable: true },
  { capability: "masters.edit", resource_id: "matrix-a", delegable: true },
  { capability: "masters.read", resource_id: "matrix-b", delegable: false },
  { capability: "capabilities.read", resource_id: null, delegable: true },
  { capability: "audit.read", resource_id: null, delegable: false },
];

it("muestra módulos y maestras contraídos y permite abrir cada recurso por su nombre", async () => {
  render(
    <AccessPermissionChoices
      options={options}
      selected={[]}
      onChange={vi.fn()}
      resources={[
        { id: "matrix-a", name: "Matriz Única" },
        { id: "matrix-b", name: "Backs Agrupados" },
      ]}
    />,
  );
  const sections = [
    ...document.querySelectorAll<HTMLDetailsElement>(
      ".access-permission-module",
    ),
  ];
  expect(sections).toHaveLength(4);
  expect(
    sections.map((section) =>
      section.querySelector("summary")?.getAttribute("aria-label"),
    ),
  ).toEqual(["Usuarios", "Maestras", "Permisos", "Actividad"]);
  expect(sections.every((section) => !section.open)).toBe(true);
  await userEvent.click(
    screen.getByLabelText("Maestras", { selector: "summary" }),
  );
  expect(sections[1].open).toBe(true);
  const resources = [
    ...sections[1].querySelectorAll<HTMLDetailsElement>(
      ".access-permission-resource",
    ),
  ];
  expect(resources).toHaveLength(2);
  expect(resources.every((resource) => !resource.open)).toBe(true);
  await userEvent.click(
    screen.getByLabelText("Matriz Única", { selector: "summary" }),
  );
  expect(resources[0].open).toBe(true);
  expect(resources[1].open).toBe(false);
  await userEvent.click(
    screen.getByLabelText("Backs Agrupados", { selector: "summary" }),
  );
  const masters = within(
    screen.getByRole("group", { name: "Permisos de Maestras" }),
  );
  expect(
    masters.getByRole("group", { name: "Permisos de Matriz Única" }),
  ).toBeTruthy();
  expect(
    masters.getByRole("group", { name: "Permisos de Backs Agrupados" }),
  ).toBeTruthy();
});

it("Asignar todos preserva permisos y delegación existentes y sólo añade faltantes de esa sección", async () => {
  const existing = { ...options[2], delegable: true };
  const preserved: AccessPermission = {
    capability: "masters.export",
    resource_id: "retirado",
    delegable: true,
  };
  const selected = [existing, options[0], preserved];
  const change = vi.fn();
  const { rerender } = render(
    <AccessPermissionChoices
      options={options}
      selected={selected}
      onChange={change}
    />,
  );
  await userEvent.click(
    screen.getByLabelText("Maestras", { selector: "summary" }),
  );
  const section = within(
    screen.getByRole("group", { name: "Permisos de Maestras" }),
  );
  await userEvent.click(
    section.getByRole("button", { name: "Asignar a todas las maestras" }),
  );
  const next = change.mock.calls[0][0] as AccessPermission[];
  expect(next).toEqual([
    ...selected,
    { ...options[3], delegable: false },
    { ...options[4], delegable: false },
  ]);
  expect(next[0]).toBe(existing);
  expect(next[2]).toBe(preserved);
  expect(
    next.some((permission) => permission.capability === "capabilities.read"),
  ).toBe(false);
  rerender(
    <AccessPermissionChoices
      options={options}
      selected={next}
      onChange={change}
    />,
  );
  const all = section.getByRole<HTMLButtonElement>("button", {
    name: "Todas las maestras asignadas",
  });
  expect(all.disabled).toBe(true);
  expect(
    screen
      .getByLabelText("Maestras", { selector: "summary" })
      .getAttribute("aria-describedby"),
  ).toBeTruthy();
});

it("sólo consulta mantiene los checklists deshabilitados y omite acciones masivas", async () => {
  render(
    <AccessPermissionChoices
      options={options}
      selected={options}
      onChange={vi.fn()}
      disabled
    />,
  );
  await userEvent.click(
    screen.getByLabelText("Usuarios", { selector: "summary" }),
  );
  const users = within(
    screen.getByRole("group", { name: "Permisos de Usuarios" }),
  );
  expect(
    users
      .getAllByRole("checkbox")
      .every((box) => (box as HTMLInputElement).disabled),
  ).toBe(true);
  expect(
    screen.queryByRole("button", { name: /Asignar todos|Todos asignados/ }),
  ).toBeNull();
  expect(
    screen.queryByLabelText("Seleccionar todos los permisos disponibles"),
  ).toBeNull();
});

it("el checkbox del área refleja el parcial, asigna sin delegación nueva y al desmarcar conserva lo ajeno a las opciones", async () => {
  const retained: AccessPermission = {
    capability: "masters.export",
    resource_id: "retirado",
    delegable: true,
  };
  const existing = { ...options[0], delegable: true };
  const change = vi.fn();
  const props = {
    options: [...options, options[0]],
    selected: [existing, retained],
    onChange: change,
    areaLabel: "COM",
  };
  const { rerender } = render(<AccessPermissionChoices {...props} disabled />);
  rerender(<AccessPermissionChoices {...props} />);
  const all = screen.getByRole<HTMLInputElement>("checkbox", {
    name: "Seleccionar todos los permisos disponibles",
  });
  expect(all.indeterminate).toBe(true);
  expect(all.getAttribute("aria-checked")).toBe("mixed");
  expect(screen.getByText("Área COM · 1 de 7 seleccionados")).toBeTruthy();
  await userEvent.click(all);
  const assigned = change.mock.calls[0][0] as AccessPermission[];
  expect(assigned).toHaveLength(8);
  expect(assigned[0]).toBe(existing);
  expect(assigned[1]).toBe(retained);
  expect(assigned.slice(2).every((permission) => !permission.delegable)).toBe(
    true,
  );
  rerender(<AccessPermissionChoices {...props} selected={assigned} />);
  expect(all.checked).toBe(true);
  expect(all.indeterminate).toBe(false);
  await userEvent.click(all);
  expect(change.mock.calls[1][0]).toEqual([retained]);
  expect(change.mock.calls[1][0][0]).toBe(retained);
});

it("el control de una maestra sólo agrega sus opciones pendientes", async () => {
  const selected = [{ ...options[2], delegable: true }];
  const change = vi.fn();
  render(
    <AccessPermissionChoices
      options={options}
      selected={selected}
      onChange={change}
      resources={[
        { id: "matrix-a", name: "Matriz Única" },
        { id: "matrix-b", name: "Backs Agrupados" },
      ]}
    />,
  );
  await userEvent.click(
    screen.getByLabelText("Maestras", { selector: "summary" }),
  );
  await userEvent.click(
    screen.getByLabelText("Matriz Única", { selector: "summary" }),
  );
  const matrix = within(
    screen.getByRole("group", { name: "Permisos de Matriz Única" }),
  );
  await userEvent.click(
    matrix.getByRole("button", { name: "Asignar todos en Matriz Única" }),
  );
  expect(change).toHaveBeenCalledExactlyOnceWith([
    ...selected,
    { ...options[3], delegable: false },
  ]);
});

it("asigna en COM sin cambiar rol, permisos ni propuesta de STC", async () => {
  const base = organizationManagement.manageable_areas[0];
  const initial: Record<"COM" | "STC", InvitationAssignment> = {
    COM: {
      area_id: "com",
      role: "viewer" as const,
      permissions: [] as AccessPermission[],
    },
    STC: {
      area_id: "stc",
      role: "viewer" as const,
      permissions: [
        { ...base.resources[0].available_permissions[0], delegable: true },
      ],
    },
  };
  const changed = vi.fn();
  function Areas() {
    const [value, setValue] = useState(initial);
    return (
      <>
        {(["COM", "STC"] as const).map((code) => (
          <InvitationAreaAccess
            key={code}
            area={{
              ...base,
              area: { id: value[code].area_id, code, name: code },
            }}
            templates={organizationManagement.role_templates}
            value={value[code]}
            onChange={(next) => {
              const updated = { ...value, [code]: next };
              changed(updated);
              setValue(updated);
            }}
          />
        ))}
      </>
    );
  }
  render(<Areas />);
  const com = within(screen.getByRole("region", { name: "Acceso en COM" }));
  await userEvent.click(
    com.getByLabelText("Maestras", { selector: "summary" }),
  );
  await userEvent.click(
    com.getByRole("button", { name: "Asignar a todas las maestras" }),
  );
  const next = changed.mock.calls[0][0];
  expect(next.STC).toBe(initial.STC);
  expect(next.COM.role).toBe("viewer");
  expect(next.COM.permissions).toEqual(
    base.resources[0].available_permissions.map((permission) => ({
      ...permission,
      delegable: false,
    })),
  );
});
