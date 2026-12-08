// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OrganizationEditor } from "./OrganizationEditor";
import { accountsApi } from "./api";
import {
  organizationMe as me,
  organizationUser as user,
  organizationManagement as base,
  organizationPreview as preview,
} from "./organizationFixtures";
import { rolePermissionPreset, areaPermissionOptions } from "./accessPresets";
import type { AccessManagement } from "./organizationModel";
import { api, ApiError } from "../../shared/api/accessClient";
it("conserva grants fuera del catálogo al cambiar roles y los revisa sin opciones técnicas", async () => {
  const grant = {
    ...me.capabilities[0],
    id: "preserved-grant",
    granted_by: "actor",
    user_id: user.id,
    capability: "masters.export" as const,
    resource_id: "retired-resource",
    delegable: true,
  };
  const snapshot = {
    ...management,
    preserved_permission_ids: [grant.id],
    permissions: [grant],
  };
  vi.spyOn(accountsApi, "accessManagement").mockResolvedValue(snapshot);
  const proposed = vi
    .spyOn(accountsApi, "previewAccess")
    .mockResolvedValue({ ...preview, mode: "area_access" });
  render(view());
  await screen.findByLabelText("Rol en AREA-A");
  await userEvent.selectOptions(
    screen.getByLabelText("Rol en AREA-A"),
    "administrator",
  );
  await userEvent.selectOptions(
    screen.getByLabelText("Rol en AREA-A"),
    "viewer",
  );
  expect(
    screen.getByText(
      "Se mantiene sin cambios 1 permiso anterior fuera de este catálogo. No se edita aquí.",
    ),
  ).toBeTruthy();
  expect(screen.queryByText("retired-resource")).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Revisar cambios de rol y permisos" }),
  );
  await waitFor(() => expect(proposed).toHaveBeenCalled());
  expect(proposed.mock.calls[0][1].permissions).toEqual([
    {
      capability: grant.capability,
      resource_id: grant.resource_id,
      delegable: grant.delegable,
    },
  ]);
  await screen.findByText(
    "Se mantiene sin cambios 1 permiso anterior fuera de este catálogo. No se edita aquí.",
  );
  expect(screen.queryByText("retired-resource")).toBeNull();
});
it("un cambio de catálogo requiere recarga explícita y no inicia un bucle", async () => {
  const read = reads();
  vi.spyOn(accountsApi, "previewAccess").mockRejectedValue(
    new ApiError(
      409,
      "permission_catalog_changed",
      {},
      undefined,
      "PRIVATE_BACKEND_MESSAGE",
    ),
  );
  render(view());
  await screen.findByLabelText("Rol en AREA-A");
  await userEvent.click(
    screen.getByRole("button", { name: "Revisar cambios de rol y permisos" }),
  );
  await screen.findByText(
    "Los permisos disponibles cambiaron. Actualiza el estado y revisa de nuevo antes de guardar.",
  );
  expect(read).toHaveBeenCalledTimes(1);
  await userEvent.click(
    screen.getByRole("button", {
      name: "Actualizar estado antes de continuar",
    }),
  );
  await screen.findByLabelText("Rol en AREA-A");
  expect(read).toHaveBeenCalledTimes(2);
});
const secondary = {
  ...base.manageable_areas[0],
  area: base.manageable_areas[1].area,
};
const management: AccessManagement = {
  ...base,
  available_actions: ["preview", "confirm", "update_area_access"],
  memberships: [
    { ...base.memberships[0], role: "viewer" },
    { id: "membership-b", area: secondary.area, role: "viewer" },
  ],
  manageable_areas: [base.manageable_areas[0], secondary],
  blockers: [
    {
      code: "move_multiple_memberships",
      message: "No se puede trasladar esta cuenta.",
    },
  ],
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
function view() {
  return (
    <OrganizationEditor
      me={me}
      user={user}
      onDirty={vi.fn()}
      onBusy={vi.fn()}
      onSaved={vi.fn().mockResolvedValue(undefined)}
      onDenied={vi.fn()}
    />
  );
}
function reads() {
  return vi
    .spyOn(accountsApi, "accessManagement")
    .mockImplementation(async (_id, _signal, areaId) => ({
      ...management,
      access_area: areaId === "area-b" ? secondary.area : base.primary_area,
    }));
}
it("asignar Maestras conserva el rol y los permisos preservados y espera la revisión antes de guardar", async () => {
  const account = {
    ...me.capabilities[0],
    id: "current-users",
    user_id: user.id,
    granted_by: "actor",
    delegable: true,
  };
  const existing = {
    ...account,
    id: "current-master",
    capability: "masters.read" as const,
    resource_id: "master-a",
    delegable: true,
  };
  const retained = {
    ...account,
    id: "preserved",
    capability: "masters.export" as const,
    resource_id: "retired-master",
    delegable: true,
  };
  vi.spyOn(accountsApi, "accessManagement").mockResolvedValue({
    ...management,
    permissions: [account, existing, retained],
    preserved_permission_ids: [retained.id],
  });
  const proposed = vi
    .spyOn(accountsApi, "previewAccess")
    .mockResolvedValue({ ...preview, mode: "area_access" });
  const confirm = vi.spyOn(accountsApi, "confirmAccess");
  render(view());
  await screen.findByLabelText("Rol en AREA-A");
  await userEvent.click(
    screen.getByLabelText("Maestras", { selector: "summary" }),
  );
  await userEvent.click(
    screen.getByLabelText("Maestra sintética A", { selector: "summary" }),
  );
  const masters = within(
    screen.getByRole("group", { name: "Permisos de Maestras" }),
  );
  await userEvent.click(
    masters.getByRole("button", { name: "Asignar a todas las maestras" }),
  );
  expect(proposed).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  expect(
    (screen.getByLabelText("Rol en AREA-A") as HTMLSelectElement).value,
  ).toBe("viewer");
  await userEvent.click(
    screen.getByRole("button", { name: "Revisar cambios de rol y permisos" }),
  );
  await waitFor(() => expect(proposed).toHaveBeenCalledOnce());
  expect(proposed.mock.calls[0][1]).toEqual({
    mode: "area_access",
    expected_revision: management.revision,
    area_id: management.access_area!.id,
    role: "viewer",
    permissions: [
      {
        capability: account.capability,
        resource_id: account.resource_id,
        delegable: true,
      },
      {
        capability: existing.capability,
        resource_id: existing.resource_id,
        delegable: true,
      },
      { capability: "masters.edit", resource_id: "master-a", delegable: false },
      {
        capability: retained.capability,
        resource_id: retained.resource_id,
        delegable: true,
      },
    ],
  });
  expect(confirm).not.toHaveBeenCalled();
});
it("Admin abierto conserva su subset; el aviso sustituye al botón y descartar restaura sin preset", async () => {
  vi.spyOn(accountsApi, "accessManagement").mockResolvedValue({
    ...management,
    memberships: management.memberships.map((member) => ({
      ...member,
      role: "administrator",
    })),
    permissions: [],
  });
  render(view());
  await screen.findByLabelText("Rol en AREA-A");
  await userEvent.click(
    screen.getByLabelText("Usuarios", { selector: "summary" }),
  );
  expect(screen.getByRole("note").textContent).toContain("Al elegir Admin");
  expect(
    screen.queryByRole("button", {
      name: "Aplicar todos los permisos disponibles",
    }),
  ).toBeNull();
  expect(
    (
      screen.getByRole("checkbox", {
        name: "Consultar usuarios",
      }) as HTMLInputElement
    ).checked,
  ).toBe(false);
  await userEvent.selectOptions(
    screen.getByLabelText("Rol en AREA-A"),
    "viewer",
  );
  await userEvent.selectOptions(
    screen.getByLabelText("Rol en AREA-A"),
    "administrator",
  );
  expect(
    (
      screen.getByRole("checkbox", {
        name: "Consultar usuarios",
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
  await userEvent.click(
    screen.getByRole("button", { name: "Descartar propuesta" }),
  );
  expect(
    (
      screen.getByRole("checkbox", {
        name: "Consultar usuarios",
      }) as HTMLInputElement
    ).checked,
  ).toBe(false);
});
it("Admin propone todas las opciones autorizadas sin escribir al abrir y confirma snapshot/hash", async () => {
  reads();
  const proposed = vi.spyOn(accountsApi, "previewAccess").mockResolvedValue({
    ...preview,
    mode: "area_access",
    effects: {
      ...preview.effects,
      memberships_before: management.memberships,
      memberships_after: management.memberships.map((member) => ({
        ...member,
        role: member.area.id === "area-a" ? "administrator" : "viewer",
      })),
    },
  });
  const confirm = vi
    .spyOn(accountsApi, "confirmAccess")
    .mockResolvedValue({ user, revision: 5 });
  render(view());
  await screen.findByLabelText("Rol en AREA-A");
  expect(proposed).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  expect(screen.queryByText("No se puede trasladar esta cuenta.")).toBeNull();
  await userEvent.selectOptions(
    screen.getByLabelText("Rol en AREA-A"),
    "administrator",
  );
  await userEvent.click(
    screen.getByLabelText("Maestras", { selector: "summary" }),
  );
  await userEvent.click(
    screen.getByLabelText("Maestra sintética A", { selector: "summary" }),
  );
  expect(
    screen
      .getAllByRole("checkbox")
      .every((box) => (box as HTMLInputElement).checked),
  ).toBe(true);
  await userEvent.click(
    screen.getByRole("button", { name: "Revisar cambios de rol y permisos" }),
  );
  await screen.findByText("Área editada");
  expect(screen.getByText("Rol anterior").nextElementSibling?.textContent).toBe(
    "Visor",
  );
  expect(
    screen.getByText("Rol propuesto").nextElementSibling?.textContent,
  ).toBe("Administrador");
  const payload = {
    mode: "area_access",
    expected_revision: base.revision,
    area_id: "area-a",
    role: "administrator",
    permissions: areaPermissionOptions(base.manageable_areas[0]),
  };
  expect(proposed).toHaveBeenCalledWith(user.id, payload);
  await userEvent.click(
    screen.getByRole("checkbox", { name: /He revisado el área/ }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar rol y permisos" }),
  );
  await waitFor(() =>
    expect(confirm).toHaveBeenCalledWith(user.id, {
      ...payload,
      plan_hash: preview.plan_hash,
    }),
  );
});
it("cambia a membresía secundaria, protege dirty y descarta snapshot al volver de área", async () => {
  const read = reads();
  render(view());
  await screen.findByLabelText("Rol en AREA-A");
  await userEvent.selectOptions(
    screen.getByLabelText("Área de roles y permisos"),
    "area-b",
  );
  await screen.findByLabelText("Rol en AREA-B");
  expect(read.mock.calls.at(-1)?.[2]).toBe("area-b");
  await userEvent.selectOptions(
    screen.getByLabelText("Rol en AREA-B"),
    "administrator",
  );
  const count = read.mock.calls.length;
  await userEvent.selectOptions(
    screen.getByLabelText("Área de roles y permisos"),
    "area-a",
  );
  expect(
    screen.getByText("Cambiar de área descartará la propuesta pendiente."),
  ).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(count);
  await userEvent.click(
    screen.getByRole("button", { name: "Descartar y cambiar de área" }),
  );
  await screen.findByLabelText("Rol en AREA-A");
  expect(
    (screen.getByLabelText("Rol en AREA-A") as HTMLSelectElement).value,
  ).toBe("viewer");
  expect(screen.queryByLabelText("Rol en AREA-B")).toBeNull();
});
it("deduplica Admin por acción/recurso y respeta opciones sin delegación; otras bases nunca la heredan", () => {
  const area = {
    ...base.manageable_areas[0],
    available_permissions: [
      ...base.manageable_areas[0].available_permissions,
      ...base.manageable_areas[0].available_permissions,
    ],
  };
  const admin = rolePermissionPreset(area, base.role_templates[1]);
  expect(admin).toHaveLength(3);
  expect(
    admin.find((permission) => permission.capability === "masters.edit")
      ?.delegable,
  ).toBe(false);
  expect(
    rolePermissionPreset(area, base.role_templates[0]).every(
      (permission) => !permission.delegable,
    ),
  ).toBe(true);
});
it.each([
  [
    "area_assignment_conflict",
    "Antes de asignar ese rol, retira las asignaciones de equipo incompatibles desde su gestión.",
  ],
  [
    "last_administrator",
    "Debe conservarse al menos una cuenta con administración activa en esta área. Asigna un administrador autorizado antes de retirar ese acceso.",
  ],
])(
  "explica el conflicto de negocio %s sin refresco forzado ni texto del servidor",
  async (code, message) => {
    const read = reads();
    vi.spyOn(accountsApi, "previewAccess").mockRejectedValue(
      new ApiError(409, code, {}, undefined, "PRIVATE_BACKEND_MESSAGE"),
    );
    render(view());
    await screen.findByLabelText("Rol en AREA-A");
    expect(screen.queryByLabelText("Motivo del cambio de acceso")).toBeNull();
    await userEvent.selectOptions(
      screen.getByLabelText("Rol en AREA-A"),
      "administrator",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Revisar cambios de rol y permisos" }),
    );
    await screen.findByText(message);
    expect(
      screen.queryByRole("button", {
        name: "Actualizar estado antes de continuar",
      }),
    ).toBeNull();
    expect(screen.queryByText("PRIVATE_BACKEND_MESSAGE")).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  },
);
it("Supervisor conserva permissions de equipo sin selector de rol ni elevación", async () => {
  vi.spyOn(accountsApi, "accessManagement").mockResolvedValue({
    ...management,
    available_actions: ["preview", "confirm"],
  });
  const proposed = vi
    .spyOn(accountsApi, "previewAccess")
    .mockResolvedValue(preview);
  render(
    <OrganizationEditor
      me={{
        ...me,
        configuration: {
          ...me.configuration,
          contexts: me.configuration.contexts.map((context) => ({
            ...context,
            role: "supervisor",
            users_scope: "team",
          })),
        },
      }}
      user={user}
      onDirty={vi.fn()}
      onBusy={vi.fn()}
      onSaved={vi.fn()}
      onDenied={vi.fn()}
    />,
  );
  await screen.findByText(/El rol no es editable/);
  await userEvent.click(
    screen.getByLabelText("Maestras", { selector: "summary" }),
  );
  await userEvent.click(
    screen.getByLabelText("Maestra sintética A", { selector: "summary" }),
  );
  expect(screen.queryByLabelText("Rol en AREA-A")).toBeNull();
  expect(
    screen.queryByRole("button", {
      name: "Aplicar todos los permisos disponibles",
    }),
  ).toBeNull();
  await userEvent.click(
    screen.getByRole("checkbox", { name: "Lectura de maestra" }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Revisar cambios de permisos" }),
  );
  await waitFor(() =>
    expect(proposed).toHaveBeenCalledWith(user.id, {
      mode: "permissions",
      expected_revision: base.revision,
      permissions: [
        {
          capability: "masters.read",
          resource_id: "master-a",
          delegable: false,
        },
      ],
    }),
  );
});
it("cambiar de actor aborta la consulta secundaria y no reutiliza su respuesta tardía", async () => {
  let finish: ((value: AccessManagement) => void) | undefined;
  const read = vi
    .spyOn(accountsApi, "accessManagement")
    .mockImplementation(async (_id, _signal, areaId) =>
      areaId === "area-b"
        ? new Promise<AccessManagement>((resolve) => {
            finish = resolve;
          })
        : management,
    );
  const result = render(view());
  await screen.findByLabelText("Rol en AREA-A");
  await userEvent.selectOptions(
    screen.getByLabelText("Área de roles y permisos"),
    "area-b",
  );
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  const signal = read.mock.calls.at(-1)?.[1];
  result.rerender(
    <OrganizationEditor
      me={{ ...me, user: { ...me.user, id: "new-actor" } }}
      user={user}
      onDirty={vi.fn()}
      onBusy={vi.fn()}
      onSaved={vi.fn()}
      onDenied={vi.fn()}
    />,
  );
  await screen.findByLabelText("Rol en AREA-A");
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    finish?.({ ...management, access_area: secondary.area }),
  );
  expect(screen.queryByLabelText("Rol en AREA-B")).toBeNull();
});
