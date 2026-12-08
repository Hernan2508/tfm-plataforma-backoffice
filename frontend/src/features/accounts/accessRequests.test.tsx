// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { components } from "../../contract";
import { api, ApiError } from "../../shared/api/accessClient";
import { AccessRequestsWorkspace } from "./AccessRequestsWorkspace";
import { AccessRequestReview } from "./AccessRequestReview";
import { accessRequestsApi } from "./accessRequestsApi";
import { accountsApi } from "./api";
import { organizationMe, organizationManagement } from "./organizationFixtures";
import { useState } from "react";
const options: components["schemas"]["UserInvitationOptions"] = {
  areas: organizationManagement.manageable_areas.map((area, index) => ({
    ...area,
    area: {
      ...area.area,
      code: index ? "STC" : "COM",
      name: index ? "Soporte" : "Comercial",
    },
  })),
  role_templates: organizationManagement.role_templates,
};
const request: components["schemas"]["AdministrativeAccessRequest"] = {
  id: "request-a",
  revision: 1,
  status: "pending_review",
  first_name: "Ana",
  last_name: "Ruiz",
  email: "ana@tfm.test",
  reason: "Revisar reportes internos",
  requested_areas: options.areas.map((area, index) => ({
    id: area.area.id,
    name: area.area.name,
    code: index ? "STC" : "COM",
  })),
  approved_areas: [],
  created_at: "2026-10-21T12:00:00Z",
  verified_at: "2026-10-21T12:05:00Z",
  decided_at: null,
  decided_by: null,
  decision_reason: "",
  verification_delivery: null,
  account: null,
};
const approved: components["schemas"]["AccessRequestDecisionResult"] = {
  id: request.id,
  revision: 2,
  status: "approved",
  approved_area_ids: ["area-a"],
  approved_user_id: "new-user",
  decided_at: "2026-10-21T13:00:00Z",
};
it("filtra antigüedad y orden en el servidor, conservando el estado", async () => {
  render(
    <AccessRequestsWorkspace
      me={organizationMe}
      requested
      personOpen={false}
      onTab={() => {}}
    >
      <span>Directorio</span>
    </AccessRequestsWorkspace>,
  );
  await userEvent.selectOptions(
    await screen.findByLabelText("Antigüedad"),
    "7",
  );
  await userEvent.selectOptions(
    screen.getByLabelText("Ordenar solicitudes"),
    "newest",
  );
  await waitFor(() =>
    expect(accessRequestsApi.list).toHaveBeenCalledWith(
      { page: 1, status: "pending_review", age: "7", order: "newest" },
      expect.any(AbortSignal),
    ),
  );
});
it("entrar en Solicitudes refresca contador y permite navegación con flechas", async () => {
  let reads = 0;
  vi.mocked(accessRequestsApi.list).mockImplementation(async () => ({
    count: reads++ ? 1 : 0,
    next: null,
    previous: null,
    results: reads > 1 ? [request] : [],
  }));
  function Workspace() {
    const [requested, setRequested] = useState(false);
    return (
      <AccessRequestsWorkspace
        me={organizationMe}
        requested={requested}
        personOpen={false}
        onTab={setRequested}
      >
        <h1>Directorio</h1>
      </AccessRequestsWorkspace>
    );
  }
  render(<Workspace />);
  await screen.findByLabelText("0 pendientes de revisión");
  const users = screen.getByRole("tab", { name: "Usuarios autorizados" });
  users.focus();
  await userEvent.keyboard("{ArrowRight}");
  await screen.findByLabelText("1 pendientes de revisión");
  const requests = screen.getByRole("tab", { name: /Solicitudes/ });
  expect(document.activeElement).toBe(requests);
  expect(requests.getAttribute("aria-selected")).toBe("true");
  await userEvent.keyboard("{Home}");
  expect(document.activeElement).toBe(users);
  expect(users.getAttribute("aria-selected")).toBe("true");
});
it("permite aprobar el máximo500 permisos dentro de128KiB en vez de bloquearlo a8KiB", async () => {
  const area = {
    ...options.areas[0],
    available_permissions: [],
    resources: Array.from({ length: 500 }, (_, index) => {
      const id = `10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
      return {
        id,
        name: `Maestra sintética ${index + 1}`,
        available_permissions: [
          {
            capability: "masters.read" as const,
            resource_id: id,
            delegable: false,
          },
        ],
      };
    }),
  };
  vi.mocked(accountsApi.invitationOptions).mockResolvedValue({
    ...options,
    areas: [area],
  });
  const approve = vi
    .spyOn(accessRequestsApi, "approve")
    .mockResolvedValue(approved);
  review();
  const areas = await screen.findByRole("group", { name: "Áreas de acceso" });
  await userEvent.click(within(areas).getByRole("checkbox", { name: /^COM/ }));
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Rol en COM" }),
    "viewer",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Proponer permisos base de Visor" }),
  );
  await userEvent.click(
    screen.getByRole("checkbox", {
      name: "He revisado las áreas, los roles y los permisos propuestos.",
    }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Aprobar e invitar" }),
  );
  await waitFor(() => expect(approve).toHaveBeenCalledTimes(1));
  expect(approve.mock.calls[0][1].area_assignments[0].permissions).toHaveLength(
    500,
  );
  const bytes = new TextEncoder().encode(
    JSON.stringify(approve.mock.calls[0][1]),
  ).byteLength;
  expect(bytes).toBeGreaterThan(8192);
  expect(bytes).toBeLessThan(128 * 1024);
}, 30000);
beforeEach(() => {
  vi.spyOn(accessRequestsApi, "options").mockResolvedValue({
    can_review_access_requests: true,
  });
  vi.spyOn(accessRequestsApi, "list").mockResolvedValue({
    count: 1,
    next: null,
    previous: null,
    results: [request],
  });
  vi.spyOn(accessRequestsApi, "get").mockResolvedValue(request);
  vi.spyOn(accountsApi, "invitationOptions").mockResolvedValue(options);
});
afterEach(() => {
  cleanup();
  api.clear();
  vi.restoreAllMocks();
});
function review() {
  const onDenied = vi.fn();
  const onChanged = vi.fn();
  render(
    <AccessRequestReview
      id={request.id}
      context="actor"
      me={organizationMe}
      onClose={vi.fn()}
      onDenied={onDenied}
      onChanged={onChanged}
    />,
  );
  return { onDenied, onChanged };
}
async function proposal() {
  const areas = await screen.findByRole("group", { name: "Áreas de acceso" });
  await userEvent.click(within(areas).getByRole("checkbox", { name: /^COM/ }));
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Rol en COM" }),
    "viewer",
  );
  await userEvent.click(
    screen.getByRole("checkbox", {
      name: "He revisado las áreas, los roles y los permisos propuestos.",
    }),
  );
}
it("la señal false oculta pestaña y contador aunque exista accounts.create y no consulta solicitudes", async () => {
  vi.mocked(accessRequestsApi.options).mockResolvedValue({
    can_review_access_requests: false,
  });
  const supervisor = {
    ...organizationMe,
    capabilities: [
      ...organizationMe.capabilities,
      {
        ...organizationMe.capabilities[0],
        capability: "accounts.create" as const,
      },
    ],
    configuration: {
      ...organizationMe.configuration,
      contexts: organizationMe.configuration.contexts.map((context) => ({
        ...context,
        role: "supervisor" as const,
        users_scope: "team" as const,
      })),
    },
  };
  render(
    <AccessRequestsWorkspace
      me={supervisor}
      requested
      personOpen={false}
      onTab={vi.fn()}
    >
      <h1>Directorio conservado</h1>
    </AccessRequestsWorkspace>,
  );
  await waitFor(() => expect(accessRequestsApi.options).toHaveBeenCalled());
  expect(screen.queryByRole("tab", { name: /Solicitudes/ })).toBeNull();
  expect(accessRequestsApi.list).not.toHaveBeenCalled();
  expect(
    screen.getByRole("heading", { name: "Directorio conservado" }),
  ).toBeTruthy();
});
it("página y filtro de solicitudes usan servidor y no muestran el motivo en la lista", async () => {
  vi.mocked(accessRequestsApi.list).mockResolvedValue({
    count: 21,
    next: "?page=2",
    previous: null,
    results: [request],
  });
  render(
    <AccessRequestsWorkspace
      me={organizationMe}
      requested
      personOpen={false}
      onTab={vi.fn()}
    >
      <h1>Directorio</h1>
    </AccessRequestsWorkspace>,
  );
  await screen.findByRole("button", { name: "Revisar solicitud de Ana Ruiz" });
  expect(screen.getByText("ana@tfm.test")).toBeTruthy();
  expect(screen.queryByText(request.reason)).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  await waitFor(() =>
    expect(accessRequestsApi.list).toHaveBeenCalledWith(
      { page: 2, status: "pending_review", age: "all", order: "oldest" },
      expect.any(AbortSignal),
    ),
  );
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Estado de la solicitud" }),
    "rejected",
  );
  await waitFor(() =>
    expect(accessRequestsApi.list).toHaveBeenCalledWith(
      { page: 1, status: "rejected", age: "all", order: "oldest" },
      expect.any(AbortSignal),
    ),
  );
});
it("cambiar actor retira inmediatamente datos y contador anteriores", async () => {
  const props = { requested: true, personOpen: false, onTab: vi.fn() };
  const view = render(
    <AccessRequestsWorkspace me={organizationMe} {...props}>
      <h1>Directorio</h1>
    </AccessRequestsWorkspace>,
  );
  await screen.findByText("ana@tfm.test");
  vi.mocked(accessRequestsApi.options).mockResolvedValue({
    can_review_access_requests: false,
  });
  view.rerender(
    <AccessRequestsWorkspace
      me={{
        ...organizationMe,
        user: { ...organizationMe.user, id: "different-actor" },
      }}
      {...props}
    >
      <h1>Directorio</h1>
    </AccessRequestsWorkspace>,
  );
  expect(screen.queryByText("ana@tfm.test")).toBeNull();
  expect(screen.queryByLabelText(/pendientes de revisión/)).toBeNull();
});
it("aprueba sólo áreas explícitas, rol y permisos vacíos sin conceder permisos implícitos", async () => {
  const approve = vi
    .spyOn(accessRequestsApi, "approve")
    .mockResolvedValue(approved);
  const direct = vi.spyOn(accountsApi, "createUser");
  vi.mocked(accessRequestsApi.get)
    .mockResolvedValueOnce(request)
    .mockResolvedValueOnce(request)
    .mockResolvedValue({
      ...request,
      revision: 2,
      status: "approved",
      approved_areas: [request.requested_areas[0]],
      decided_at: approved.decided_at,
    });
  review();
  await proposal();
  expect(screen.getByText("Áreas sin aprobar: STC")).toBeTruthy();
  await userEvent.click(
    screen.getByRole("button", { name: "Aprobar e invitar" }),
  );
  await screen.findByText(/Solicitud aprobada. Invitación solicitada;/);
  expect(approve.mock.calls[0][1]).toEqual({
    request_id: expect.any(String),
    expected_revision: 1,
    reason: "",
    area_assignments: [{ area_id: "area-a", role: "viewer", permissions: [] }],
  });
  expect(direct).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Cerrar solicitud" })
        .matches(":disabled"),
    ).toBe(false),
  );
});
it("rechaza con motivo opcional sin crear usuario ni invitar", async () => {
  const reject = vi.spyOn(accessRequestsApi, "reject").mockResolvedValue({
    ...approved,
    status: "rejected",
    approved_area_ids: [],
    approved_user_id: null,
  });
  const approve = vi.spyOn(accessRequestsApi, "approve");
  const direct = vi.spyOn(accountsApi, "createUser");
  review();
  await screen.findByRole("button", { name: "Rechazar solicitud" });
  await userEvent.click(
    screen.getByRole("button", { name: "Rechazar solicitud" }),
  );
  await screen.findByText(
    "Solicitud rechazada. No se ha solicitado un correo de rechazo.",
  );
  expect(reject.mock.calls[0][1]).toEqual({
    request_id: expect.any(String),
    expected_revision: 1,
    reason: "",
  });
  expect(approve).not.toHaveBeenCalled();
  expect(direct).not.toHaveBeenCalled();
});
it("preflight503 conserva propuesta editable y reintentar lectura no decide", async () => {
  const approve = vi
    .spyOn(accessRequestsApi, "approve")
    .mockResolvedValue(approved);
  vi.mocked(accessRequestsApi.get)
    .mockResolvedValueOnce(request)
    .mockRejectedValueOnce(new ApiError(503, "service_unavailable"))
    .mockResolvedValue(request);
  review();
  await proposal();
  await userEvent.click(
    screen.getByRole("button", { name: "Aprobar e invitar" }),
  );
  await screen.findByText(
    /Tu propuesta sigue editable y no se ha enviado una decisión/,
  );
  expect(
    screen.getByRole("combobox", { name: "Rol en COM" }).matches(":disabled"),
  ).toBe(false);
  expect(approve).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Reintentar lectura" }),
  );
  await screen.findByText(/Lectura comprobada/);
  expect(approve).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Aprobar e invitar" }),
  );
  await waitFor(() => expect(approve).toHaveBeenCalledTimes(1));
});
it("POST503 bloquea cambio de decisión y reintenta UUID y payload idénticos", async () => {
  const approve = vi
    .spyOn(accessRequestsApi, "approve")
    .mockRejectedValueOnce(new ApiError(503, "service_unavailable"))
    .mockResolvedValue(approved);
  review();
  await proposal();
  await userEvent.click(
    screen.getByRole("button", { name: "Aprobar e invitar" }),
  );
  const retry = await screen.findByRole("button", {
    name: "Reintentar aprobación",
  });
  expect(
    screen
      .getByRole("button", { name: "Rechazar solicitud" })
      .matches(":disabled"),
  ).toBe(true);
  expect(
    screen.getByRole("combobox", { name: "Rol en COM" }).matches(":disabled"),
  ).toBe(true);
  expect(approve).toHaveBeenCalledTimes(1);
  await userEvent.click(retry);
  await waitFor(() => expect(approve).toHaveBeenCalledTimes(2));
  expect(approve.mock.calls[1][1]).toEqual(approve.mock.calls[0][1]);
});
it.each([403, 404])(
  "la denegación%s en preflight retira el modal por el callback sin aprobar",
  async (status) => {
    vi.mocked(accessRequestsApi.get)
      .mockResolvedValueOnce(request)
      .mockRejectedValue(
        new ApiError(
          status,
          status === 403 ? "permission_denied" : "not_found",
        ),
      );
    const approve = vi.spyOn(accessRequestsApi, "approve");
    const { onDenied } = review();
    await proposal();
    await userEvent.click(
      screen.getByRole("button", { name: "Aprobar e invitar" }),
    );
    await waitFor(() => expect(onDenied).toHaveBeenCalled());
    expect(approve).not.toHaveBeenCalled();
  },
);
it("opciones modificadas se bloquean antes del POST sin quitar permisos silenciosamente", async () => {
  vi.mocked(accountsApi.invitationOptions)
    .mockResolvedValueOnce(options)
    .mockResolvedValue({ ...options, areas: [] });
  const approve = vi.spyOn(accessRequestsApi, "approve");
  review();
  await proposal();
  await userEvent.click(
    screen.getByRole("button", { name: "Aprobar e invitar" }),
  );
  await screen.findByText(/La solicitud o las opciones cambiaron/);
  expect(approve).not.toHaveBeenCalled();
});
it("CSRF en la decisión conserva propuesta y UUID sin tratarlo como revocación", async () => {
  const approve = vi
    .spyOn(accessRequestsApi, "approve")
    .mockRejectedValueOnce(new ApiError(403, "csrf_failed"))
    .mockResolvedValue(approved);
  const { onDenied } = review();
  await proposal();
  await userEvent.click(
    screen.getByRole("button", { name: "Aprobar e invitar" }),
  );
  await screen.findByText(
    "La protección del formulario cambió. Vuelve a intentarlo.",
  );
  expect(onDenied).not.toHaveBeenCalled();
  expect(
    screen.getByRole("combobox", { name: "Rol en COM" }).matches(":disabled"),
  ).toBe(false);
  await userEvent.click(
    screen.getByRole("button", { name: "Aprobar e invitar" }),
  );
  await waitFor(() => expect(approve).toHaveBeenCalledTimes(2));
  expect(approve.mock.calls[1][1]).toEqual(approve.mock.calls[0][1]);
});
it("detalle denegado retira datos, modal y contador sin bucle automático", async () => {
  vi.mocked(accessRequestsApi.get).mockRejectedValue(
    new ApiError(404, "not_found"),
  );
  render(
    <AccessRequestsWorkspace
      me={organizationMe}
      requested
      personOpen={false}
      onTab={vi.fn()}
    >
      <h1>Directorio conservado</h1>
    </AccessRequestsWorkspace>,
  );
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Revisar solicitud de Ana Ruiz",
    }),
  );
  await screen.findByText(
    "El acceso a las solicitudes dejó de estar disponible.",
  );
  expect(screen.queryByText("ana@tfm.test")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByLabelText(/pendientes de revisión/)).toBeNull();
  await waitFor(() =>
    expect(accessRequestsApi.options).toHaveBeenCalledTimes(2),
  );
  expect(accessRequestsApi.list).toHaveBeenCalledTimes(2);
});
it("una decisión refresca contador y al cerrar devuelve foco al encabezado visible si ya no existe la fila", async () => {
  let decided = false;
  vi.mocked(accessRequestsApi.list).mockImplementation(async () => ({
    count: decided ? 0 : 1,
    next: null,
    previous: null,
    results: decided ? [] : [request],
  }));
  vi.spyOn(accessRequestsApi, "reject").mockImplementation(async () => {
    decided = true;
    return {
      ...approved,
      status: "rejected",
      approved_area_ids: [],
      approved_user_id: null,
    };
  });
  render(
    <AccessRequestsWorkspace
      me={organizationMe}
      requested
      personOpen={false}
      onTab={vi.fn()}
    >
      <h1>Directorio oculto</h1>
    </AccessRequestsWorkspace>,
  );
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Revisar solicitud de Ana Ruiz",
    }),
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Rechazar solicitud" }),
  );
  await screen.findByText(
    "Solicitud rechazada. No se ha solicitado un correo de rechazo.",
  );
  await screen.findByLabelText("0 pendientes de revisión");
  await userEvent.click(
    screen.getByRole("button", { name: "Cerrar solicitud" }),
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Solicitudes de acceso" }),
    ),
  );
});
