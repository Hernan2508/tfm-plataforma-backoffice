// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InvitationForm } from "./InvitationForm";
import { accountsApi } from "./api";
import {
  organizationMe,
  organizationUser,
  organizationManagement,
} from "./organizationFixtures";
import { ApiError, type Me } from "../../shared/api/accessClient";

function identity(): Me {
  return {
    ...organizationMe,
    capabilities: ["scope-a", "scope-b"].map((scope_id) => ({
      ...organizationMe.capabilities[0],
      capability: "accounts.create",
      scope_id,
    })),
    configuration: {
      ...organizationMe.configuration,
      mail_policy: { mode: "gmail", recipient_policy: "test_or_real" },
      contexts: [
        {
          ...organizationMe.configuration.contexts[0],
          area: { id: "area-a", code: "COM", name: "Comercial" },
        },
        {
          ...organizationMe.configuration.contexts[0],
          scope_id: "scope-b",
          area: { id: "area-b", code: "STC", name: "Soporte" },
        },
      ],
    },
  };
}
async function fill() {
  await userEvent.click(screen.getByText("Invitar usuario"));
  await userEvent.type(screen.getByLabelText("Nombres"), "Ana");
  await userEvent.type(screen.getByLabelText("Apellidos"), "Ruiz");
  await userEvent.type(
    screen.getByLabelText("Correo electrónico"),
    "ana@example.com",
  );
  await userEvent.selectOptions(screen.getByLabelText("Rol en COM"), "viewer");
  await userEvent.click(
    screen.getByLabelText(
      "He revisado las áreas, los roles y los permisos seleccionados.",
    ),
  );
}
beforeEach(() => {
  vi.spyOn(accountsApi, "invitationOptions").mockResolvedValue({
    areas: organizationManagement.manageable_areas.map((area, index) => ({
      ...area,
      area: {
        ...area.area,
        code: index ? "STC" : "COM",
        name: index ? "Soporte" : "Comercial",
      },
    })),
    role_templates: organizationManagement.role_templates,
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("muestra el rechazo de áreas del servidor junto al checklist", async () => {
  vi.spyOn(accountsApi, "createUser").mockRejectedValue(
    new ApiError(400, "validation_error", {
      area_assignments: ["Una de las áreas ya no está autorizada."],
    }),
  );
  render(<InvitationForm me={identity()} onSuccess={vi.fn()} />);
  await fill();
  await userEvent.click(
    screen.getByRole("button", { name: "Enviar invitación" }),
  );
  await screen.findByText("Una de las áreas ya no está autorizada.");
  expect(
    screen
      .getByRole("group", { name: "Áreas de acceso" })
      .getAttribute("aria-invalid"),
  ).toBe("true");
});

it.each([false, true])(
  "envía una sola solicitud con áreas organizativas, ambas=%s",
  async (both) => {
    const create = vi
      .spyOn(accountsApi, "createUser")
      .mockResolvedValue(organizationUser);
    render(<InvitationForm me={identity()} onSuccess={vi.fn()} />);
    await fill();
    expect(
      (screen.getByRole("checkbox", { name: /COM/ }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    if (both) {
      await userEvent.click(screen.getByRole("checkbox", { name: /STC/ }));
      await userEvent.selectOptions(
        screen.getByLabelText("Rol en STC"),
        "administrator",
      );
      await userEvent.click(
        screen.getByLabelText(
          "He revisado las áreas, los roles y los permisos seleccionados.",
        ),
      );
    }
    expect(
      screen.getByText(`${both ? 2 : 1} de 2 áreas seleccionadas`),
    ).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: "Enviar invitación" }),
    );
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith({
      first_name: "Ana",
      last_name: "Ruiz",
      email: "ana@example.com",
      area_assignments: both
        ? [
            { area_id: "area-a", role: "viewer", permissions: [] },
            { area_id: "area-b", role: "administrator", permissions: [] },
          ]
        : [{ area_id: "area-a", role: "viewer", permissions: [] }],
    });
  },
);
it("exige al menos una selección y explica el error junto al grupo", async () => {
  const create = vi.spyOn(accountsApi, "createUser");
  render(<InvitationForm me={identity()} onSuccess={vi.fn()} />);
  await fill();
  await userEvent.click(screen.getByRole("checkbox", { name: /COM/ }));
  await userEvent.click(
    screen.getByRole("button", { name: "Enviar invitación" }),
  );
  const group = screen.getByRole("group", { name: "Áreas de acceso" });
  expect(group.getAttribute("aria-invalid")).toBe("true");
  expect(
    document.getElementById(
      group.getAttribute("aria-describedby")!.split(" ").at(-1)!,
    )?.textContent,
  ).toBe("Selecciona al menos un área para la invitación.");
  expect(create).not.toHaveBeenCalled();
});
it("muestra checkbox incluso para una sola área autorizada", async () => {
  const me = identity();
  me.capabilities = me.capabilities.slice(0, 1);
  render(<InvitationForm me={me} onSuccess={vi.fn()} />);
  await userEvent.click(screen.getByText("Invitar usuario"));
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  expect(screen.queryByRole("checkbox", { name: /STC/ })).toBeNull();
});
it("sin coincidencia entre Administrador y permiso no ofrece invitación", () => {
  const me = identity();
  me.configuration.contexts = me.configuration.contexts.map((context) => ({
    ...context,
    role: "viewer",
  }));
  render(<InvitationForm me={me} onSuccess={vi.fn()} />);
  expect(screen.queryByText("Invitar usuario")).toBeNull();
});
it("carga opciones al abrir y no permite enviar tras una denegación", async () => {
  vi.mocked(accountsApi.invitationOptions).mockRejectedValue(
    new ApiError(403, "permission_denied"),
  );
  render(<InvitationForm me={identity()} onSuccess={vi.fn()} />);
  expect(accountsApi.invitationOptions).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText("Invitar usuario"));
  await screen.findByRole("alert");
  expect(
    screen.queryByRole("button", { name: "Enviar invitación" }),
  ).toBeNull();
});
it("cambiar el correo invalida la revisión y bloquea el POST hasta reconfirmar", async () => {
  const create = vi
    .spyOn(accountsApi, "createUser")
    .mockResolvedValue(organizationUser);
  render(<InvitationForm me={identity()} onSuccess={vi.fn()} />);
  await fill();
  await userEvent.clear(screen.getByLabelText("Correo electrónico"));
  await userEvent.type(
    screen.getByLabelText("Correo electrónico"),
    "otra@example.com",
  );
  const confirmation = screen.getByLabelText(
    "He revisado las áreas, los roles y los permisos seleccionados.",
  );
  expect((confirmation as HTMLInputElement).checked).toBe(false);
  await userEvent.click(
    screen.getByRole("button", { name: "Enviar invitación" }),
  );
  expect(create).not.toHaveBeenCalled();
  expect(
    screen.getByText("Revisa y confirma los accesos antes de enviar.", {
      selector: ".field-error",
    }),
  ).toBeTruthy();
  await userEvent.click(confirmation);
  await userEvent.click(
    screen.getByRole("button", { name: "Enviar invitación" }),
  );
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  expect(create.mock.calls[0][0].email).toBe("otra@example.com");
});
it("exige rol explícito y descarta permisos y revisión al cambiarlo", async () => {
  const create = vi.spyOn(accountsApi, "createUser");
  render(<InvitationForm me={identity()} onSuccess={vi.fn()} />);
  await fill();
  await userEvent.click(
    screen.getByRole("button", { name: "Proponer permisos base de Visor" }),
  );
  await userEvent.click(
    screen.getByLabelText("Maestras", { selector: "summary" }),
  );
  await userEvent.click(
    screen.getByLabelText("Maestra sintética A", { selector: "summary" }),
  );
  expect(
    (
      screen.getByRole("checkbox", {
        name: "Lectura de maestra",
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
  expect(
    (
      screen.getByRole("checkbox", {
        name: "Puede conceder esta acción a otras personas",
      }) as HTMLInputElement
    ).checked,
  ).toBe(false);
  await userEvent.selectOptions(
    screen.getByLabelText("Rol en COM"),
    "administrator",
  );
  expect(
    (
      screen.getByRole("checkbox", {
        name: "Lectura de maestra",
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
  expect(
    (
      screen.getByLabelText(
        "He revisado las áreas, los roles y los permisos seleccionados.",
      ) as HTMLInputElement
    ).checked,
  ).toBe(false);
  await userEvent.selectOptions(screen.getByLabelText("Rol en COM"), "");
  await userEvent.click(
    screen.getByRole("button", { name: "Enviar invitación" }),
  );
  expect(
    screen.getByText("Selecciona un rol en cada área.", {
      selector: ".field-error",
    }),
  ).toBeTruthy();
  expect(create).not.toHaveBeenCalled();
});
it("deseleccionar y volver a seleccionar un área no recupera rol ni permisos", async () => {
  render(<InvitationForm me={identity()} onSuccess={vi.fn()} />);
  await fill();
  await userEvent.click(
    screen.getByRole("button", { name: "Proponer permisos base de Visor" }),
  );
  await userEvent.click(screen.getByRole("checkbox", { name: /COM/ }));
  await userEvent.click(screen.getByRole("checkbox", { name: /COM/ }));
  expect((screen.getByLabelText("Rol en COM") as HTMLSelectElement).value).toBe(
    "",
  );
  expect(
    screen.queryByRole("checkbox", { name: "Lectura de maestra" }),
  ).toBeNull();
});
it("descarta selección y datos al revalidar la autoridad", async () => {
  const me = identity();
  const view = render(<InvitationForm me={me} onSuccess={vi.fn()} />);
  await fill();
  await userEvent.click(screen.getByRole("checkbox", { name: /STC/ }));
  view.rerender(
    <InvitationForm
      me={{ ...me, capabilities: me.capabilities.slice(1) }}
      onSuccess={vi.fn()}
    />,
  );
  await userEvent.click(screen.getByText("Invitar usuario"));
  expect(screen.queryByRole("checkbox", { name: /COM/ })).toBeNull();
  expect(
    (screen.getByRole("checkbox", { name: /STC/ }) as HTMLInputElement).checked,
  ).toBe(true);
  expect(
    (screen.getByLabelText("Correo electrónico") as HTMLInputElement).value,
  ).toBe("");
});
