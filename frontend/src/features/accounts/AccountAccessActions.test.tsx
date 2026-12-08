// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AccountAccessActions } from "./AccountAccessActions";
import { accountsApi } from "./api";
import type { Me, User } from "../../shared/api/accessClient";
import { organizationManagement } from "./organizationFixtures";
beforeEach(() => {
  vi.spyOn(accountsApi, "accessManagement").mockResolvedValue({
    ...organizationManagement,
    invitation: {
      delivery: null,
      state: "pending",
      expires_at: null,
      activated_at: null,
      can_resend: true,
    },
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const user: User = {
  id: "target",
  display_name: "Persona sintética",
  email: "target@tfm.test",
  status: "active",
  scope_id: "a",
  created_at: "",
  updated_at: "",
};
it.each([
  ["deactivate", "accounts.deactivate", "active", "Desactivar usuario"],
  ["reactivate", "accounts.reactivate", "inactive", "Reactivar por invitación"],
  ["invitations/resend", "accounts.create", "pending", "Reenviar invitación"],
  [
    "sessions/revoke-all",
    "accounts.sessions.revoke",
    "active",
    "Cerrar todas las sesiones",
  ],
] as const)(
  "conserva motivo y confirmación obligatoria en %s",
  async (action, capability, status, title) => {
    const target = { ...user, status };
    const me = {
      user: { ...user, id: "actor" },
      capabilities: [{ capability, scope_id: "a", resource_id: null }],
    } as Me;
    const request = vi
      .spyOn(accountsApi, "userAction")
      .mockResolvedValue(target);
    const changed = vi.fn().mockResolvedValue(undefined);
    const notifyOperation = vi.fn().mockResolvedValue(undefined);
    render(
      <AccountAccessActions
        me={me}
        user={target}
        busy={false}
        onDirty={vi.fn()}
        onBusy={vi.fn()}
        onDenied={vi.fn()}
        changed={changed}
        notifyOperation={notifyOperation}
      />,
    );
    await userEvent.click(
      await screen.findByText(title, { selector: "summary" }),
    );
    await userEvent.type(
      screen.getByLabelText("Motivo"),
      "Prueba sintética autorizada",
    );
    await userEvent.click(screen.getByRole("button", { name: title }));
    expect(request).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: title }));
    await waitFor(() => expect(changed).toHaveBeenCalledWith(target));
    expect(request).toHaveBeenCalledWith("target", action, {
      reason: "Prueba sintética autorizada",
    });
    if (action === "invitations/resend" || action === "reactivate")
      await waitFor(() =>
        expect(notifyOperation).toHaveBeenCalledWith("Invitación solicitada."),
      );
    else expect(notifyOperation).not.toHaveBeenCalled();
  },
);
it.each(["pending", "expired", "activated", "unavailable"] as const)(
  "muestra únicamente el estado de invitación acreditado: %s",
  async (state) => {
    vi.mocked(accountsApi.accessManagement).mockResolvedValue({
      ...organizationManagement,
      invitation: {
        delivery: null,
        state,
        expires_at: null,
        activated_at: state === "activated" ? "2026-10-18T10:00:00Z" : null,
        can_resend: state === "pending" || state === "expired",
      },
    });
    render(
      <AccountAccessActions
        me={
          {
            user: { ...user, id: "actor" },
            capabilities: [
              { capability: "accounts.read", scope_id: "a", resource_id: null },
              {
                capability: "accounts.create",
                scope_id: "a",
                resource_id: null,
              },
            ],
          } as Me
        }
        user={{
          ...user,
          status:
            state === "activated" || state === "unavailable"
              ? "active"
              : "pending",
        }}
        busy={false}
        onBusy={vi.fn()}
        onDirty={vi.fn()}
        onDenied={vi.fn()}
        changed={vi.fn()}
      />,
    );
    const label = {
      pending: "Pendiente de aceptación",
      expired: "Invitación vencida",
      activated: "Invitación activada con aceptación registrada",
      unavailable: "Aceptación de invitación no acreditada",
    }[state];
    await screen.findByText(label);
    expect(
      !!screen.queryByText("Reenviar invitación", { selector: "summary" }),
    ).toBe(state === "pending" || state === "expired");
  },
);
it("cuenta activa y envío aceptado no acreditan activación de invitación", async () => {
  vi.mocked(accountsApi.accessManagement).mockResolvedValue({
    ...organizationManagement,
    invitation: {
      state: "unavailable",
      expires_at: null,
      activated_at: "2026-10-18T10:00:00Z",
      can_resend: false,
      delivery: {
        status: "sent",
        transport: "gmail",
        attempts: 1,
        error_code: null,
        created_at: "2026-10-18T10:00:00Z",
        attempt_started_at: "2026-10-18T10:00:00Z",
        accepted_at: "2026-10-18T10:00:00Z",
        next_attempt_at: null,
      },
    },
  });
  render(
    <AccountAccessActions
      me={
        {
          user: { ...user, id: "actor" },
          capabilities: [
            { capability: "accounts.read", scope_id: "a", resource_id: null },
          ],
        } as Me
      }
      user={user}
      busy={false}
      onDirty={vi.fn()}
      onBusy={vi.fn()}
      onDenied={vi.fn()}
      changed={vi.fn()}
    />,
  );
  await screen.findByText("Aceptación de invitación no acreditada");
  expect(screen.getByText("Aceptado por Gmail")).toBeTruthy();
  expect(screen.queryByText(/Activación registrada:/)).toBeNull();
  expect(
    screen.queryByText("Invitación activada con aceptación registrada"),
  ).toBeNull();
});
it("no deja gestión vacía ni acciones sobre uno mismo o fuera del acceso autorizado", () => {
  const me = {
    user: { ...user, id: "actor" },
    capabilities: [
      { capability: "accounts.deactivate", scope_id: "b", resource_id: null },
    ],
  } as Me;
  const { container, rerender } = render(
    <AccountAccessActions
      me={me}
      user={user}
      busy={false}
      onDirty={vi.fn()}
      onBusy={vi.fn()}
      onDenied={vi.fn()}
      changed={vi.fn()}
    />,
  );
  expect(container.textContent).toBe("");
  rerender(
    <AccountAccessActions
      me={{ ...me, user }}
      user={user}
      busy={false}
      onDirty={vi.fn()}
      onBusy={vi.fn()}
      onDenied={vi.fn()}
      changed={vi.fn()}
    />,
  );
  expect(container.textContent).toBe("");
});
it("limpia todos los formularios tras éxito antes de liberar la protección de cambios", async () => {
  const me = {
    user: { ...user, id: "actor" },
    capabilities: ["accounts.deactivate", "accounts.sessions.revoke"].map(
      (capability) => ({ capability, scope_id: "a", resource_id: null }),
    ),
  } as Me;
  vi.spyOn(accountsApi, "userAction").mockResolvedValue(user);
  const dirty = vi.fn();
  const { container } = render(
    <AccountAccessActions
      me={me}
      user={user}
      busy={false}
      onDirty={dirty}
      onBusy={vi.fn()}
      onDenied={vi.fn()}
      changed={vi.fn().mockResolvedValue(undefined)}
    />,
  );
  await userEvent.click(
    screen.getByText("Desactivar usuario", { selector: "summary" }),
  );
  await userEvent.click(
    screen.getByText("Cerrar todas las sesiones", { selector: "summary" }),
  );
  const reasons = screen.getAllByLabelText("Motivo");
  await userEvent.type(reasons[0], "Motivo de desactivación");
  await userEvent.type(reasons[1], "Otra acción sin enviar");
  await userEvent.click(screen.getAllByRole("checkbox")[0]);
  await userEvent.click(
    screen.getByRole("button", { name: "Desactivar usuario" }),
  );
  await screen.findByText(/Se han limpiado los motivos/);
  expect(
    Array.from(
      container.querySelectorAll<HTMLInputElement>('input[name="reason"]'),
    ).every((input) => input.value === ""),
  ).toBe(true);
  expect(container.querySelectorAll("details[open]")).toHaveLength(0);
  expect(dirty).toHaveBeenLastCalledWith(false);
});
