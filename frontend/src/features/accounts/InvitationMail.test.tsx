// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { components } from "../../contract";
import { api, ApiError, type Me } from "../../shared/api/accessClient";
import { AccountsPage } from "./AccountsPage";
import { AccountAccessActions } from "./AccountAccessActions";
import { InvitationDelivery } from "./InvitationDelivery";
import { accountsApi } from "./api";
import {
  organizationMe,
  organizationUser,
  organizationManagement,
} from "./organizationFixtures";
type Policy = NonNullable<Me["configuration"]["mail_policy"]>;
type Delivery = components["schemas"]["InvitationMailDelivery"];
const gmail: Policy = { mode: "gmail", recipient_policy: "test_or_real" };
const capture: Policy = { mode: "capture", recipient_policy: "test_only" };
function identity(policy?: Policy): Me {
  return {
    ...organizationMe,
    capabilities: [
      { ...organizationMe.capabilities[0], capability: "accounts.create" },
    ],
    configuration: {
      ...organizationMe.configuration,
      ...(policy ? { mail_policy: policy } : {}),
    },
  };
}
function page(
  policy?: Policy,
  notifyOperation = vi.fn().mockResolvedValue(undefined),
) {
  return render(
    <AccountsPage
      me={identity(policy)}
      navigate={vi.fn()}
      refresh={vi.fn().mockResolvedValue(undefined)}
      notifyOperation={notifyOperation}
    />,
  );
}
async function fill(policy: Policy | undefined, email: string) {
  await userEvent.click(screen.getByText("Invitar usuario"));
  await userEvent.type(screen.getByLabelText("Nombres"), "Ana");
  await userEvent.type(screen.getByLabelText("Apellidos"), "Ruiz");
  const field = screen.getByLabelText("Correo electrónico");
  await userEvent.type(field, email);
  await userEvent.selectOptions(
    screen.getByLabelText("Rol en AREA-A"),
    "viewer",
  );
  await userEvent.click(
    screen.getByLabelText(
      "He revisado las áreas, los roles y los permisos seleccionados.",
    ),
  );
  return field;
}
beforeEach(() => {
  vi.spyOn(accountsApi, "invitationOptions").mockResolvedValue({
    areas: organizationManagement.manageable_areas,
    role_templates: organizationManagement.role_templates,
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it.each([undefined, capture])(
  "capture o política ausente explica .test junto al correo sin enviar correos reales: %j",
  async (policy) => {
    const create = vi.spyOn(accountsApi, "createUser");
    page(policy);
    const field = await fill(policy, "ana@example.com");
    await userEvent.click(
      screen.getByRole("button", { name: "Enviar invitación" }),
    );
    await screen.findByText(
      "En el modo de pruebas solo se admiten direcciones terminadas en .test.",
    );
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(
      document.getElementById(
        field.getAttribute("aria-describedby")!.split(" ").at(-1)!,
      )?.textContent,
    ).toContain(".test");
    expect(create).not.toHaveBeenCalled();
    expect(screen.queryByText("Revisa los campos indicados.")).toBeNull();
  },
);
it.each([
  [gmail, "ana@example.com"],
  [gmail, "ana@tfm.test"],
  [capture, "ana@tfm.test"],
] as const)(
  "solicita invitación conforme a política sin afirmar entrega: %j / %s",
  async (policy, email) => {
    const create = vi
      .spyOn(accountsApi, "createUser")
      .mockResolvedValue({ ...organizationUser, email });
    const notifyOperation = vi.fn().mockResolvedValue(undefined);
    page(policy, notifyOperation);
    await fill(policy, email);
    await userEvent.click(
      screen.getByRole("button", { name: "Enviar invitación" }),
    );
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        first_name: "Ana",
        last_name: "Ruiz",
        email,
        area_assignments: [
          { area_id: "area-a", role: "viewer", permissions: [] },
        ],
      }),
    );
    await screen.findByText(
      "Usuario creado. Invitación solicitada; consulta el estado del envío en su ficha.",
    );
    expect(notifyOperation).toHaveBeenCalledWith("Invitación solicitada.");
    expect(
      screen.queryByText(/Invitación entregada|Correo recibido/),
    ).toBeNull();
  },
);
it("un error de email del servidor queda junto al campo y con resumen específico", async () => {
  vi.spyOn(accountsApi, "createUser").mockRejectedValue(
    new ApiError(400, "validation_error", {
      email: ["Este correo ya está registrado."],
    }),
  );
  page(gmail);
  const field = await fill(gmail, "ana@example.com");
  await userEvent.click(
    screen.getByRole("button", { name: "Enviar invitación" }),
  );
  await screen.findByText(
    "Revisa el correo de la invitación: Este correo ya está registrado.",
  );
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(
    screen.getByText("Este correo ya está registrado.", {
      selector: ".field-error",
    }),
  ).toBeTruthy();
  expect(screen.queryByText("Revisa los campos indicados.")).toBeNull();
});
const delivery: Delivery = {
  transport: "gmail",
  status: "pending",
  attempts: 1,
  error_code: null,
  created_at: "2026-10-19T10:00:00Z",
  attempt_started_at: "2026-10-19T10:01:00Z",
  accepted_at: null,
  next_attempt_at: null,
};
it.each([
  ["pending", "En cola"],
  ["retry", "Reintento programado"],
  ["captured", "Capturado en buzón de pruebas"],
  ["failed", "Falló el envío"],
  ["sending", "Enviando"],
  ["sent", "Aceptado por Gmail"],
  ["blocked", "Envío bloqueado"],
  ["uncertain", "Resultado no confirmado"],
] as const)(
  "presenta el estado %s sin recepción ni acciones automáticas",
  (status, label) => {
    render(
      <InvitationDelivery
        delivery={{
          ...delivery,
          status,
          transport: status === "captured" ? "capture" : "gmail",
          accepted_at:
            status === "sent" || status === "captured"
              ? "2026-10-19T10:02:00Z"
              : null,
          next_attempt_at: status === "retry" ? "2026-10-19T10:05:00Z" : null,
        }}
      />,
    );
    expect(screen.getByText(label)).toBeTruthy();
    expect(
      screen.getByText(/no acredita llegada al buzón, lectura ni aceptación/),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    if (status === "uncertain")
      expect(screen.getByText(/Requiere revisión/)).toBeTruthy();
    if (status === "retry")
      expect(screen.getByText("Próximo intento programado")).toBeTruthy();
  },
);
it("la aceptación SMTP es independiente de la aceptación del usuario y no hay credenciales, destinatarios ni cuerpos", async () => {
  const secret = "PRIVATE_SMTP_BODY_TOKEN";
  const enriched = {
    ...delivery,
    status: "sent" as const,
    accepted_at: "2026-10-19T10:02:00Z",
    error_code: secret,
    token: secret,
    body: secret,
    recipient: secret,
    password: secret,
  };
  vi.spyOn(accountsApi, "accessManagement").mockResolvedValue({
    ...organizationManagement,
    invitation: {
      state: "unavailable",
      expires_at: null,
      activated_at: null,
      can_resend: false,
      delivery: enriched,
    },
  });
  const write = vi.spyOn(accountsApi, "userAction");
  const { container } = render(
    <AccountAccessActions
      me={organizationMe}
      user={organizationUser}
      busy={false}
      onDirty={vi.fn()}
      onBusy={vi.fn()}
      changed={vi.fn()}
      onDenied={vi.fn()}
    />,
  );
  await screen.findByText("Aceptado por Gmail");
  expect(
    screen.getByText("Aceptación de invitación no acreditada"),
  ).toBeTruthy();
  expect(
    screen.queryByText(/Invitación activada con aceptación registrada/),
  ).toBeNull();
  expect(container.innerHTML).not.toContain(secret);
  expect(
    screen.getByText("Hay una incidencia registrada en el envío."),
  ).toBeTruthy();
  expect(write).not.toHaveBeenCalled();
});
it("un registro histórico capturado conserva el transporte aunque la política actual sea Gmail", async () => {
  vi.spyOn(accountsApi, "accessManagement").mockResolvedValue({
    ...organizationManagement,
    invitation: {
      ...organizationManagement.invitation,
      delivery: {
        ...delivery,
        transport: "capture",
        status: "captured",
        accepted_at: "2026-10-19T10:02:00Z",
      },
    },
  });
  render(
    <AccountAccessActions
      me={{
        ...organizationMe,
        configuration: { ...organizationMe.configuration, mail_policy: gmail },
      }}
      user={organizationUser}
      busy={false}
      onDirty={vi.fn()}
      onBusy={vi.fn()}
      changed={vi.fn()}
      onDenied={vi.fn()}
    />,
  );
  await screen.findByText("Capturado en buzón de pruebas");
  expect(screen.queryByText("Aceptado por Gmail")).toBeNull();
  expect(screen.getByText("Captura registrada")).toBeTruthy();
});
it("sin último envío no inventa aceptación ni intentos", () => {
  render(<InvitationDelivery delivery={null} />);
  expect(screen.getByText("Sin información de envío registrada.")).toBeTruthy();
  expect(screen.queryByText("Intentos registrados")).toBeNull();
});
