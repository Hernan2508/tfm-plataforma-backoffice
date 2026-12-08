// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AccountOrganizationProposal } from "./AccountOrganizationProposal";
import { OrganizationProposal } from "./OrganizationProposal";
import { OrganizationReview } from "./OrganizationReview";
import {
  organizationManagement as base,
  organizationUser as user,
  organizationMe as me,
  organizationPreview as preview,
} from "./organizationFixtures";
const retired = {
  ...me.capabilities[0],
  id: "retired",
  granted_by: "actor",
  capability: "masters.export" as const,
  resource_id: "retired-resource",
  delegable: true,
};
const grants = [
  retired,
  {
    ...me.capabilities[0],
    granted_by: "actor",
    capability: "masters.read" as const,
    resource_id: "master-a",
    delegable: false,
  },
  { ...me.capabilities[0], granted_by: "actor", delegable: true },
];
const management = {
  ...base,
  preserved_permission_ids: [retired.id],
  memberships: base.memberships.map((member) => ({
    ...member,
    role: "viewer" as const,
  })),
  permissions: [
    ...grants,
    { ...grants[0], id: "external", scope_id: "scope-b" },
  ],
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it.each([false, true])(
  "Editar conserva snapshot exacto en misma área y retira sin copiar al trasladar=%s",
  async (moving) => {
    const propose = vi.fn().mockResolvedValue(undefined);
    render(
      <AccountOrganizationProposal
        user={user}
        management={management}
        busy={false}
        onDirty={vi.fn()}
        onPreview={propose}
      />,
    );
    expect(screen.queryByText("Proponer permisos del rol")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByLabelText("Rol organizativo")).toBeNull();
    if (moving)
      await userEvent.selectOptions(
        screen.getByLabelText("Área principal"),
        "area-b",
      );
    await userEvent.type(
      screen.getByLabelText("Motivo del cambio de acceso"),
      "Cambio sintético",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Revisar efectos antes de guardar" }),
    );
    await waitFor(() =>
      expect(propose).toHaveBeenCalledWith({
        expected_revision: base.revision,
        area_id: moving ? "area-b" : "area-a",
        role: "viewer",
        reason: "Cambio sintético",
        permissions: moving
          ? []
          : grants.map(({ capability, resource_id, delegable }) => ({
              capability,
              resource_id,
              delegable,
            })),
      }),
    );
    if (moving)
      expect(screen.getByText(/no copiará permisos al destino/)).toBeTruthy();
  },
);
it("Permisos conserva rol legacy nulo enviando exclusivamente mode/revisión/permisos", async () => {
  const propose = vi.fn().mockResolvedValue(undefined);
  render(
    <OrganizationProposal
      management={base}
      user={user}
      busy={false}
      onDirty={vi.fn()}
      onPreview={propose}
    />,
  );
  expect(screen.queryByLabelText("Rol organizativo")).toBeNull();
  expect(screen.queryByLabelText("Área principal")).toBeNull();
  await userEvent.click(
    screen.getByLabelText("Maestras", { selector: "summary" }),
  );
  await userEvent.click(
    screen.getByLabelText("Maestra sintética A", { selector: "summary" }),
  );
  await userEvent.click(
    screen.getByRole("checkbox", { name: "Lectura de maestra" }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Revisar cambios de permisos" }),
  );
  expect(propose).toHaveBeenCalledWith({
    mode: "permissions",
    expected_revision: base.revision,
    permissions: [
      { capability: "masters.read", resource_id: "master-a", delegable: false },
    ],
  });
});
it("bloquea confirmar cambio de rol si preview altera permisos en la misma área", () => {
  render(
    <OrganizationReview
      purpose="organization"
      management={management}
      me={me}
      proposal={{
        expected_revision: 4,
        area_id: "area-a",
        role: "viewer",
        permissions: [],
        reason: "Sintético",
      }}
      preview={preview}
      busy={false}
      uncertain={false}
      onConfirm={vi.fn()}
      onBack={vi.fn()}
    />,
  );
  expect(screen.getByRole("alert").textContent).toMatch(
    /cambios de permisos inesperados/,
  );
  expect(
    (
      screen.getByRole("button", {
        name: "Confirmar área principal",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});
