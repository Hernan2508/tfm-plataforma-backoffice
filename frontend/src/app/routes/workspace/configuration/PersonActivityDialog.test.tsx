// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  api,
  ApiError,
  type AuditEvent,
  type Page,
  type User,
} from "../../../../shared/api/accessClient";
import { AccountsTable } from "../../../../features/accounts/AccountsTable";
import {
  organizationMe,
  organizationUser,
} from "../../../../features/accounts/organizationFixtures";
import { PersonActivityDialog } from "../../../../features/audit/PersonActivityDialog";
import {
  explicitPeriod,
  recentPeriod,
} from "../../../../features/audit/activityQueries";
const person = {
  ...organizationUser,
  id: "bb7d8c9e-1111-4444-8888-123456789abc",
};
const me = {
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
  capabilities: [
    ...organizationMe.capabilities,
    {
      ...organizationMe.capabilities[0],
      id: "audit",
      capability: "audit.read" as const,
    },
  ],
};
const actor: AuditEvent = {
  id: "actor-event",
  actor_id: person.id,
  actor_display_name: person.display_name,
  account_id: "other-account",
  account_display_name: "Otro destinatario sintético",
  action: "updateUser",
  outcome: "success",
  occurred_at: "2026-10-18T10:00:00Z",
  operation_id: null,
  correlation_id: "synthetic-correlation",
  details: {},
};
const recipient: AuditEvent = {
  ...actor,
  id: "recipient-event",
  actor_id: "another-actor",
  actor_display_name: "Otro actor sintético",
  account_id: person.id,
  account_display_name: person.display_name,
  action: "grantCapability",
};
const data: Page<AuditEvent> = {
  count: 3,
  next: "?page=2",
  previous: null,
  results: [actor, recipient],
};
const empty: Page<AuditEvent> = {
  count: 0,
  next: null,
  previous: null,
  results: [],
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
function Harness() {
  const [selected, setSelected] = useState<User>();
  return (
    <>
      <AccountsTable
        users={[person]}
        me={me}
        busy={false}
        permissions
        onOpen={vi.fn()}
        onProfile={vi.fn()}
        onActivity={setSelected}
      />
      {selected && (
        <PersonActivityDialog
          me={me}
          person={selected}
          onClose={() => setSelected(undefined)}
        />
      )}
    </>
  );
}
it("consulta UUID fijo, distingue actor y destinatario, pagina y devuelve el foco al botón de usuarios", async () => {
  let nextPage!: (value: Page<AuditEvent>) => void;
  const request = vi
    .spyOn(api, "request")
    .mockResolvedValueOnce(data)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          nextPage = resolve;
        }),
    );
  render(<Harness />);
  const trigger = screen.getByRole("button", {
    name: `Actividad de ${person.display_name}`,
  });
  await userEvent.click(trigger);
  const modal = screen.getByRole("dialog", {
    name: `Actividad de ${person.display_name}`,
  });
  await within(modal).findByText("Otro actor sintético");
  expect(within(modal).getByText("Persona seleccionada · actor")).toBeTruthy();
  expect(
    within(modal).getByText("Persona seleccionada · destinatario"),
  ).toBeTruthy();
  expect(within(modal).getByText("Otro destinatario sintético")).toBeTruthy();
  const firstPath = String(request.mock.calls[0][0]);
  expect(firstPath.split("?")[0]).toBe("/access-events");
  const first = new URLSearchParams(firstPath.split("?")[1]);
  expect(first.get("user_id")).toBe(person.id);
  expect(first.get("page")).toBe("1");
  const expected = explicitPeriod(
    ...(Object.values(recentPeriod(7)) as [string, string]),
  );
  expect(first.get("since")).toBe(expected.since);
  expect(first.get("until")).toBe(expected.until);
  expect(first.has("search")).toBe(false);
  expect(first.has("scope_id")).toBe(false);
  const table = within(modal).getByRole("table");
  const detailButton = within(modal).getAllByRole("button", {
    name: /^Ver detalle de/,
  })[0];
  await userEvent.click(detailButton);
  const detail = screen.getByRole("dialog", { name: "Detalle de actividad" });
  expect(within(detail).getByText("Perú (America/Lima)")).toBeTruthy();
  const closeButtons = within(detail).getAllByRole("button", {
    name: "Cerrar",
  });
  expect(closeButtons).toHaveLength(1);
  expect(closeButtons[0].closest(".modal-footer")).toBeTruthy();
  expect(closeButtons[0].querySelector("svg")).toBeTruthy();
  await userEvent.click(closeButtons[0]);
  expect(document.activeElement).toBe(detailButton);
  await userEvent.click(detailButton);
  await userEvent.keyboard("{Escape}");
  expect(document.activeElement).toBe(detailButton);
  await userEvent.click(
    within(modal).getByRole("button", { name: "Siguiente" }),
  );
  expect(within(modal).getByRole("table")).toBe(table);
  expect(within(modal).getByText("Otro actor sintético")).toBeTruthy();
  expect(detailButton.matches(":disabled")).toBe(true);
  expect(
    within(modal)
      .getByRole("button", { name: "Siguiente" })
      .matches(":disabled"),
  ).toBe(true);
  await act(async () =>
    nextPage({
      ...data,
      next: null,
      previous: "?page=1",
      results: [
        {
          ...actor,
          id: "page-two",
          actor_display_name: "Actor segunda página",
        },
      ],
    }),
  );
  await within(modal).findByText("Actor segunda página");
  expect(within(modal).getByRole("table")).toBe(table);
  expect(within(modal).queryByText("Otro actor sintético")).toBeNull();
  const second = new URLSearchParams(
    String(request.mock.calls[1][0]).split("?")[1],
  );
  expect(second.get("user_id")).toBe(person.id);
  expect(second.get("page")).toBe("2");
  expect(request).toHaveBeenCalledTimes(2);
  await userEvent.click(within(modal).getByRole("button", { name: "Cerrar" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});
it("cambiar persona, identidad o generación descarta filas y respuestas pendientes del contexto anterior", async () => {
  let pending!: (value: Page<AuditEvent>) => void;
  const request = vi
    .spyOn(api, "request")
    .mockResolvedValueOnce(data)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          pending = resolve;
        }),
    )
    .mockResolvedValue(empty);
  const generation = vi.spyOn(api, "sessionGeneration").mockReturnValue(1);
  const view = render(
    <PersonActivityDialog me={me} person={person} onClose={vi.fn()} />,
  );
  await screen.findByText("Otro actor sintético");
  await userEvent.click(
    screen.getAllByRole("button", { name: /^Ver detalle de/ })[0],
  );
  expect(
    screen.getByRole("dialog", { name: "Detalle de actividad" }),
  ).toBeTruthy();
  const nextPerson = {
    ...person,
    id: "bb7d8c9e-2222-4444-8888-123456789abc",
    display_name: "Segunda persona",
  };
  view.rerender(
    <PersonActivityDialog me={me} person={nextPerson} onClose={vi.fn()} />,
  );
  expect(screen.queryByText("Otro actor sintético")).toBeNull();
  expect(
    screen.queryByRole("dialog", { name: "Detalle de actividad" }),
  ).toBeNull();
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  generation.mockReturnValue(2);
  view.rerender(
    <PersonActivityDialog
      me={{ ...me, user: { ...me.user, id: "reader-new" } }}
      person={nextPerson}
      onClose={vi.fn()}
    />,
  );
  await screen.findByText(/No hay actividad de esta persona/);
  await act(async () => pending(data));
  expect(screen.queryByText("Otro actor sintético")).toBeNull();
  expect(
    screen.queryByRole("dialog", { name: "Detalle de actividad" }),
  ).toBeNull();
});
it.each([401, 403])(
  "una denegación %s retira las filas sin conservarlas ni ofrecer reintento",
  async (status) => {
    vi.spyOn(api, "request")
      .mockResolvedValueOnce(data)
      .mockRejectedValueOnce(new ApiError(status, "permission_denied"));
    render(<PersonActivityDialog me={me} person={person} onClose={vi.fn()} />);
    await screen.findByText("Otro actor sintético");
    await userEvent.click(screen.getByRole("button", { name: "Siguiente" }));
    expect(screen.queryByText("Otro actor sintético")).toBeNull();
    await screen.findByRole("alert");
    expect(screen.queryByRole("table")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Reintentar actividad" }),
    ).toBeNull();
  },
);
it("retira el diálogo al perder permiso o sección sin otra consulta", async () => {
  const request = vi.spyOn(api, "request").mockResolvedValue(data);
  const view = render(
    <PersonActivityDialog me={me} person={person} onClose={vi.fn()} />,
  );
  await screen.findByText("Otro actor sintético");
  view.rerender(
    <PersonActivityDialog
      me={organizationMe}
      person={person}
      onClose={vi.fn()}
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(
    <PersonActivityDialog
      me={{ ...me, configuration: { ...me.configuration, sections: [] } }}
      person={person}
      onClose={vi.fn()}
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(request).toHaveBeenCalledOnce();
});
it("muestra carga, permite reintentar un error recuperable y explica el periodo vacío", async () => {
  let complete!: (value: Page<AuditEvent>) => void;
  vi.spyOn(api, "request")
    .mockRejectedValueOnce(new ApiError(503, "service_unavailable"))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
  render(<PersonActivityDialog me={me} person={person} onClose={vi.fn()} />);
  const retry = await screen.findByRole("button", {
    name: "Reintentar actividad",
  });
  await userEvent.click(retry);
  expect(screen.getByRole("status").textContent).toBe("Cargando…");
  await act(async () => complete(empty));
  expect(
    screen.getByText(/No hay actividad de esta persona en los últimos 7 días/),
  ).toBeTruthy();
});
