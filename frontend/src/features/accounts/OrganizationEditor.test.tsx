// @vitest-environment jsdom
import { StrictMode } from "react";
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
import { OrganizationProposal } from "./OrganizationProposal";
import { accountsApi } from "./api";
import { api, ApiError } from "../../shared/api/accessClient";
import {
  organizationManagement as baseManagement,
  organizationMe as me,
  organizationUser as user,
  organizationPreview as preview,
} from "./organizationFixtures";
const management = {
  ...baseManagement,
  memberships: baseManagement.memberships.map((member) => ({
    ...member,
    role: "viewer" as const,
  })),
};
import type { AccessPreview } from "./organizationModel";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it("sin capabilities.read no consulta management ni presenta una matriz aparentemente vacía", () => {
  const read = vi.spyOn(accountsApi, "accessManagement");
  render(
    <OrganizationEditor
      me={{
        ...me,
        capabilities: me.capabilities.filter(
          (grant) => grant.capability !== "capabilities.read",
        ),
      }}
      user={user}
      onDirty={vi.fn()}
      onBusy={vi.fn()}
      onSaved={vi.fn()}
      onDenied={vi.fn()}
    />,
  );
  expect(
    screen.getByText(/No tienes permiso para consultar los accesos/),
  ).toBeTruthy();
  expect(read).not.toHaveBeenCalled();
  expect(screen.queryByRole("checkbox")).toBeNull();
});
it("con lectura y sin preview muestra permisos marcados deshabilitados, sin confirmar ni descartar noops", async () => {
  vi.spyOn(accountsApi, "accessManagement").mockResolvedValue({
    ...management,
    available_actions: [],
    permissions: [
      { ...me.capabilities[0], granted_by: "actor", user_id: user.id },
    ],
  });
  render(
    <OrganizationEditor
      me={me}
      user={user}
      onDirty={vi.fn()}
      onBusy={vi.fn()}
      onSaved={vi.fn()}
      onDenied={vi.fn()}
    />,
  );
  await userEvent.click(
    await screen.findByLabelText("Usuarios", { selector: "summary" }),
  );
  const permission = screen.getByRole("checkbox", {
    name: "Consultar usuarios",
  });
  expect((permission as HTMLInputElement).checked).toBe(true);
  expect((permission as HTMLInputElement).disabled).toBe(true);
  expect(
    screen.queryByRole("button", { name: /Revisar|Confirmar|Descartar/ }),
  ).toBeNull();
});
it("modificar un permiso editable conserva una sola copia de concesiones fuera de las opciones editables", async () => {
  const proposed = vi.fn().mockResolvedValue(undefined);
  const retained = {
    ...me.capabilities[0],
    granted_by: "actor",
    id: "retained",
    user_id: user.id,
    capability: "masters.export" as const,
    resource_id: "master-a",
  };
  render(
    <OrganizationProposal
      management={{ ...management, permissions: [retained] }}
      user={user}
      busy={false}
      onDirty={vi.fn()}
      onPreview={proposed}
    />,
  );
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
  expect(proposed.mock.calls[0][0].permissions).toEqual([
    { capability: "masters.export", resource_id: "master-a", delegable: true },
    { capability: "masters.read", resource_id: "master-a", delegable: false },
  ]);
});
async function prepare() {
  await screen.findByRole("heading", { name: "Permisos por módulo" });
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
}
it("usa solo acciones autorizadas y revisa delegación sin Persona, Área, rol o motivo editables", async () => {
  const proposed = vi.fn().mockResolvedValue(undefined);
  render(
    <OrganizationProposal
      management={management}
      user={user}
      busy={false}
      onDirty={vi.fn()}
      onPreview={proposed}
    />,
  );
  expect(screen.queryByLabelText("Plantilla de permisos")).toBeNull();
  expect(screen.queryByLabelText("Rol organizativo")).toBeNull();
  expect(screen.queryByLabelText("Área principal")).toBeNull();
  expect(screen.queryByLabelText("Motivo del cambio de acceso")).toBeNull();
  await userEvent.click(
    screen.getByLabelText("Usuarios", { selector: "summary" }),
  );
  await userEvent.click(
    screen.getByLabelText("Maestras", { selector: "summary" }),
  );
  await userEvent.click(
    screen.getByLabelText("Maestra sintética A", { selector: "summary" }),
  );
  await userEvent.click(
    screen.getByRole("checkbox", { name: "Consultar usuarios" }),
  );
  await userEvent.click(
    screen.getByRole("checkbox", {
      name: "Puede conceder esta acción a otras personas",
    }),
  );
  await userEvent.click(
    screen.getByRole("checkbox", { name: "Lectura de maestra" }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Revisar cambios de permisos" }),
  );
  expect(proposed).toHaveBeenCalledWith({
    mode: "permissions",
    expected_revision: 4,
    permissions: [
      { capability: "accounts.read", resource_id: null, delegable: true },
      { capability: "masters.read", resource_id: "master-a", delegable: false },
    ],
  });
});
it("funciona en StrictMode: preview no guarda y confirm envía propuesta/hash exactos, libera busy", async () => {
  vi.spyOn(accountsApi, "accessManagement").mockResolvedValue(management);
  const readPreview = vi
    .spyOn(accountsApi, "previewAccess")
    .mockResolvedValue(preview);
  const confirm = vi
    .spyOn(accountsApi, "confirmAccess")
    .mockResolvedValue({ user, revision: 5 });
  const saved = vi.fn().mockResolvedValue(undefined);
  const busy = vi.fn();
  render(
    <StrictMode>
      <OrganizationEditor
        me={me}
        user={user}
        onDirty={vi.fn()}
        onBusy={busy}
        onSaved={saved}
        onDenied={vi.fn()}
      />
    </StrictMode>,
  );
  await prepare();
  await screen.findByRole("heading", { name: "Revisar efectos del cambio" });
  expect(saved).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  expect(
    screen.getByText("Sesiones que se cerrarán").nextElementSibling
      ?.textContent,
  ).toBe("2");
  await userEvent.click(
    screen.getByRole("checkbox", { name: /He revisado el área/ }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar permisos" }),
  );
  await waitFor(() => expect(saved).toHaveBeenCalledWith(user));
  expect(confirm).toHaveBeenCalledWith("target", {
    ...readPreview.mock.calls[0][1],
    plan_hash: "plan-sintetico",
  });
  await waitFor(() => expect(busy).toHaveBeenLastCalledWith(false));
});
it("descarta respuesta preview tardía tras cambiar generación y actor", async () => {
  vi.spyOn(accountsApi, "accessManagement").mockResolvedValue(management);
  let finish!: (value: AccessPreview) => void;
  vi.spyOn(accountsApi, "previewAccess").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const saved = vi.fn();
  const props = {
    user,
    onDirty: vi.fn(),
    onBusy: vi.fn(),
    onSaved: saved,
    onDenied: vi.fn(),
  };
  const { rerender } = render(
    <StrictMode>
      <OrganizationEditor me={me} {...props} />
    </StrictMode>,
  );
  await prepare();
  act(() => api.clear());
  rerender(
    <StrictMode>
      <OrganizationEditor
        me={{ ...me, user: { ...me.user, id: "new-actor" } }}
        {...props}
      />
    </StrictMode>,
  );
  await screen.findByRole("heading", { name: "Permisos por módulo" });
  await act(async () => finish(preview));
  expect(
    screen.queryByRole("heading", { name: "Revisar efectos del cambio" }),
  ).toBeNull();
  expect(saved).not.toHaveBeenCalled();
});
it("conflicto exige refrescar y volver a revisar, sin repetir confirmación", async () => {
  vi.spyOn(accountsApi, "accessManagement").mockResolvedValue(management);
  vi.spyOn(accountsApi, "previewAccess").mockResolvedValue(preview);
  const confirm = vi
    .spyOn(accountsApi, "confirmAccess")
    .mockRejectedValue(new ApiError(409, "conflict"));
  render(
    <OrganizationEditor
      me={me}
      user={user}
      onDirty={vi.fn()}
      onBusy={vi.fn()}
      onSaved={vi.fn()}
      onDenied={vi.fn()}
    />,
  );
  await prepare();
  await screen.findByRole("heading", { name: "Revisar efectos del cambio" });
  await userEvent.click(
    screen.getByRole("checkbox", { name: /He revisado el área/ }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar permisos" }),
  );
  await screen.findByText(/El estado cambió/);
  expect(confirm).toHaveBeenCalledOnce();
  expect(
    screen.queryByRole("button", { name: "Confirmar permisos" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", {
      name: "Actualizar estado antes de continuar",
    }),
  ).toBeTruthy();
});
it("archivo solo con acción servidor y motivo/confirmación; sin acción no muestra Eliminar", async () => {
  const read = vi
    .spyOn(accountsApi, "accessManagement")
    .mockResolvedValue({ ...management, available_actions: ["archive"] });
  const archived = {
    ...user,
    archived_at: "2026-10-15T20:00:00Z",
    status: "inactive" as const,
  };
  const archive = vi.spyOn(accountsApi, "archive").mockResolvedValue(archived);
  const saved = vi.fn().mockResolvedValue(undefined);
  const props = {
    me,
    user,
    onDirty: vi.fn(),
    onBusy: vi.fn(),
    onSaved: saved,
    onDenied: vi.fn(),
  };
  const { unmount } = render(<OrganizationEditor archiveOnly {...props} />);
  await screen.findByRole("button", { name: "Eliminar usuario" });
  const section = screen
    .getByRole("heading", { name: "Eliminar usuario" })
    .closest("section")!;
  expect(within(section).queryByLabelText("Motivo de eliminación")).toBeNull();
  await userEvent.click(
    within(section).getByRole("button", { name: "Eliminar usuario" }),
  );
  expect(archive).not.toHaveBeenCalled();
  await userEvent.click(within(section).getByRole("checkbox"));
  await userEvent.click(
    within(section).getByRole("button", { name: "Eliminar usuario" }),
  );
  await waitFor(() => expect(saved).toHaveBeenCalledWith(archived));
  expect(archive).toHaveBeenCalledWith("target", {
    expected_revision: 4,
  });
  unmount();
  read.mockResolvedValue({ ...management, available_actions: [] });
  render(<OrganizationEditor {...props} />);
  await screen.findByText(/Solo consulta/);
  expect(screen.queryByRole("button", { name: "Eliminar usuario" })).toBeNull();
});
it("bloqueo de traslado no impide revisar rol en área actual y restauración no revive permisos", async () => {
  const read = vi.spyOn(accountsApi, "accessManagement").mockResolvedValue({
    ...management,
    blockers: [
      {
        code: "move_multiple_memberships",
        message: "No puedes trasladar una cuenta con varias pertenencias.",
      },
    ],
  });
  const { unmount } = render(
    <OrganizationEditor
      me={me}
      user={user}
      onDirty={vi.fn()}
      onBusy={vi.fn()}
      onSaved={vi.fn()}
      onDenied={vi.fn()}
    />,
  );
  await screen.findByRole("heading", { name: "Permisos por módulo" });
  expect(
    (
      screen.getByRole("button", {
        name: "Revisar cambios de permisos",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
  unmount();
  read.mockResolvedValue({ ...management, available_actions: ["reactivate"] });
  const restore = vi
    .spyOn(accountsApi, "userAction")
    .mockResolvedValue({ ...user, status: "pending", archived_at: null });
  render(
    <OrganizationEditor
      me={me}
      user={{
        ...user,
        status: "inactive",
        archived_at: "2026-10-15T20:00:00Z",
      }}
      onDirty={vi.fn()}
      onBusy={vi.fn()}
      onSaved={vi.fn().mockResolvedValue(undefined)}
      onDenied={vi.fn()}
    />,
  );
  await screen.findByLabelText("Motivo de restauración");
  await userEvent.type(
    screen.getByLabelText("Motivo de restauración"),
    "Restauración sintética",
  );
  await userEvent.click(
    screen.getByRole("checkbox", { name: /Confirmo la restauración/ }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Restaurar por invitación" }),
  );
  await waitFor(() =>
    expect(restore).toHaveBeenCalledWith("target", "reactivate", {
      reason: "Restauración sintética",
    }),
  );
});
it("descarta confirmación tardía tras cambio de sesión y mantiene limpio el nuevo contexto", async () => {
  vi.spyOn(accountsApi, "accessManagement").mockResolvedValue(management);
  vi.spyOn(accountsApi, "previewAccess").mockResolvedValue(preview);
  let finish!: (value: { user: typeof user; revision: number }) => void;
  vi.spyOn(accountsApi, "confirmAccess").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const saved = vi.fn().mockResolvedValue(undefined);
  const props = {
    user,
    onDirty: vi.fn(),
    onBusy: vi.fn(),
    onSaved: saved,
    onDenied: vi.fn(),
  };
  const { rerender } = render(
    <StrictMode>
      <OrganizationEditor me={me} {...props} />
    </StrictMode>,
  );
  await prepare();
  await screen.findByRole("heading", { name: "Revisar efectos del cambio" });
  await userEvent.click(
    screen.getByRole("checkbox", { name: /He revisado el área/ }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar permisos" }),
  );
  act(() => api.clear());
  rerender(
    <StrictMode>
      <OrganizationEditor
        me={{ ...me, user: { ...me.user, id: "new-session" } }}
        {...props}
      />
    </StrictMode>,
  );
  await screen.findByRole("heading", { name: "Permisos por módulo" });
  await act(async () => finish({ user, revision: 5 }));
  expect(saved).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("heading", { name: "Revisar efectos del cambio" }),
  ).toBeNull();
});
it("no solicita ni permite organización sobre la cuenta propia", async () => {
  const read = vi.spyOn(accountsApi, "accessManagement");
  render(
    <OrganizationEditor
      me={{ ...me, user }}
      user={user}
      onDirty={vi.fn()}
      onBusy={vi.fn()}
      onSaved={vi.fn()}
      onDenied={vi.fn()}
    />,
  );
  expect(screen.getByText(/tu propia cuenta/)).toBeTruthy();
  expect(read).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("Plantilla de permisos")).toBeNull();
});
it("al guardar accesos de una cuenta pendiente indica reenviar invitación sin enviarla automáticamente", async () => {
  vi.spyOn(accountsApi, "accessManagement").mockResolvedValue(management);
  vi.spyOn(accountsApi, "previewAccess").mockResolvedValue(preview);
  const pending = { ...user, status: "pending" as const };
  vi.spyOn(accountsApi, "confirmAccess").mockResolvedValue({
    user: pending,
    revision: 5,
  });
  const resend = vi.spyOn(accountsApi, "userAction");
  const saved = vi.fn().mockResolvedValue(undefined);
  render(
    <OrganizationEditor
      me={me}
      user={pending}
      onDirty={vi.fn()}
      onBusy={vi.fn()}
      onSaved={saved}
      onDenied={vi.fn()}
    />,
  );
  await prepare();
  await screen.findByRole("heading", { name: "Revisar efectos del cambio" });
  await userEvent.click(
    screen.getByRole("checkbox", { name: /He revisado el área/ }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar permisos" }),
  );
  await waitFor(() =>
    expect(saved).toHaveBeenCalledWith(
      pending,
      expect.stringMatching(/reenviar la invitación/),
    ),
  );
  expect(resend).not.toHaveBeenCalled();
});
