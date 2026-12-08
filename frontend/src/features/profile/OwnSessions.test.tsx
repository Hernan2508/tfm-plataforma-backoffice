// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  cleanup,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OwnSessions } from "./OwnSessions";
import { profileApi } from "./api";
import type { components } from "../../contract";
import { api, ApiError } from "../../shared/api/accessClient";
const session: components["schemas"]["OwnSession"] = {
  id: "11111111-1111-4111-8111-111111111111",
  alias: "Equipo sintético",
  is_current: true,
  started_at: "2026-10-18T10:00:00Z",
  activity_at: "2026-10-18T12:00:00Z",
  expires_at: "2099-10-18T12:00:00Z",
  revoked_at: null,
  remember_me: false,
  browser_family: null,
  os_family: null,
  device_type: null,
  ip_address: null,
  approximate_location: null,
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it("limita la selección a veinte y conserva la revisión sin ejecutar cierres", async () => {
  const rows = Array.from({ length: 21 }, (_, index) => ({
    ...session,
    id: `11111111-1111-4111-8111-${String(index).padStart(12, "0")}`,
    alias: `Sesión ${index + 1}`,
    is_current: false,
  }));
  vi.spyOn(profileApi, "sessions").mockResolvedValue({
    count: rows.length,
    next: null,
    previous: null,
    results: rows,
  });
  const revoke = vi.spyOn(profileApi, "revokeSelected");
  render(own("selection-limit"));
  await screen.findByRole("checkbox", { name: "Sesión 21" });
  const boxes = within(screen.getByRole("list")).getAllByRole("checkbox");
  for (const box of boxes.slice(0, 20)) fireEvent.click(box);
  expect((boxes[20] as HTMLInputElement).disabled).toBe(true);
  await userEvent.click(
    screen.getByRole("button", { name: "Revisar cierre de sesiones" }),
  );
  expect(
    within(screen.getByRole("dialog")).getAllByRole("listitem"),
  ).toHaveLength(20);
  expect(revoke).not.toHaveBeenCalled();
});
function setup() {
  vi.spyOn(profileApi, "sessions").mockResolvedValue({
    count: 2,
    next: null,
    previous: null,
    results: [
      session,
      {
        ...session,
        id: "22222222-2222-4222-8222-222222222222",
        alias: "Caducada sintética",
        is_current: false,
        expires_at: "2000-01-01T00:00:00Z",
      },
    ],
  });
  const clear = vi.fn();
  const notify = vi.fn().mockResolvedValue(undefined);
  render(
    <OwnSessions
      context="actor"
      timeZone="America/Lima"
      clearSession={clear}
      notify={notify}
      currentSession={{
        idle_expires_at: "2099-10-18T11:00:00Z",
        absolute_expires_at: "2099-10-19T12:00:00Z",
      }}
    />,
  );
  return { clear, notify };
}
it("guarda alias con su valor previo CAS sin revocar y mantiene caducadas fuera de selección", async () => {
  const alias = vi
    .spyOn(profileApi, "alias")
    .mockResolvedValue({ ...session, alias: "Mi portátil" });
  const revoke = vi.spyOn(profileApi, "revokeSelected");
  const { notify } = setup();
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Editar alias de Equipo sintético",
    }),
  );
  const field = screen.getByLabelText("Alias de esta sesión (opcional)");
  await userEvent.clear(field);
  await userEvent.type(field, "Mi portátil");
  await userEvent.click(screen.getByRole("button", { name: "Guardar alias" }));
  expect(alias).toHaveBeenCalledWith(session.id, {
    alias: "Mi portátil",
    expected_alias: "Equipo sintético",
  });
  expect(revoke).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(notify).toHaveBeenCalledWith("Alias de sesión guardado."),
  );
  expect(
    (
      screen.getByRole("checkbox", {
        name: /Caducada sintética/,
      }) as HTMLInputElement
    ).disabled,
  ).toBe(true);
});
it("revisa selección y exige confirmación explícita antes de cerrar la sesión actual y salir", async () => {
  const revoke = vi.spyOn(profileApi, "revokeSelected").mockResolvedValue({
    requested: 1,
    revoked: 1,
    already_closed: 0,
    current_revoked: true,
  });
  const { clear } = setup();
  await userEvent.click(
    await screen.findByRole("checkbox", { name: /Equipo sintético/ }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Revisar cierre de sesiones" }),
  );
  const dialog = screen.getByRole("dialog", {
    name: "Revisar cierre de sesiones propias",
  });
  expect(within(dialog).getByText(/Incluye esta sesión/)).toBeTruthy();
  expect(
    (
      within(dialog).getByRole("button", {
        name: "Confirmar cierre seleccionado",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(revoke).not.toHaveBeenCalled();
  await userEvent.click(within(dialog).getByRole("checkbox"));
  await userEvent.click(
    within(dialog).getByRole("button", {
      name: "Confirmar cierre seleccionado",
    }),
  );
  expect(revoke).toHaveBeenCalledWith({
    session_ids: [session.id],
    include_current: true,
    confirm: true,
  });
  await waitFor(() => expect(clear).toHaveBeenCalledOnce());
});
it("un conflicto de alias conserva la entrada y ofrece recargar sin reintento automático", async () => {
  const alias = vi
    .spyOn(profileApi, "alias")
    .mockRejectedValue(new ApiError(409, "conflict"));
  setup();
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Editar alias de Equipo sintético",
    }),
  );
  const field = screen.getByLabelText("Alias de esta sesión (opcional)");
  await userEvent.clear(field);
  await userEvent.type(field, "Nombre pendiente");
  await userEvent.click(screen.getByRole("button", { name: "Guardar alias" }));
  await screen.findByRole("button", {
    name: "Descartar alias pendiente y actualizar sesiones",
  });
  expect((field as HTMLInputElement).value).toBe("Nombre pendiente");
  expect(alias).toHaveBeenCalledOnce();
});
it("incluye límites solo en la sesión actual e integra el cierre total con confirmación", async () => {
  const revoke = vi.spyOn(profileApi, "revokeOwn").mockResolvedValue(undefined);
  const { clear } = setup();
  const current = (
    await screen.findByRole("checkbox", { name: /Equipo sintético/ })
  ).closest("li")!;
  expect(within(current).getByText("Límite por inactividad")).toBeTruthy();
  expect(within(current).getByText("Límite absoluto")).toBeTruthy();
  expect(within(current).queryByText("Vigencia")).toBeNull();
  expect(
    within(current).getByRole("button", {
      name: "Editar alias de Equipo sintético",
    }).textContent,
  ).toBe("Editar alias");
  await userEvent.click(
    screen.getByText("Cerrar todas mis sesiones", { selector: "summary" }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Cerrar todas mis sesiones" }),
  );
  expect(revoke).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("checkbox", {
      name: "Confirmo el cierre de todas mis sesiones",
    }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Cerrar todas mis sesiones" }),
  );
  await waitFor(() =>
    expect(clear).toHaveBeenCalledWith("Todas tus sesiones han sido cerradas."),
  );
  expect(revoke).toHaveBeenCalledOnce();
});
const currentSession = {
  idle_expires_at: "2099-10-18T11:00:00Z",
  absolute_expires_at: "2099-10-19T12:00:00Z",
};
const emptyPage = { count: 0, next: null, previous: null, results: [] };
function own(context = "own-current") {
  return (
    <OwnSessions
      context={context}
      timeZone="America/Lima"
      clearSession={vi.fn()}
      notify={vi.fn().mockResolvedValue(undefined)}
      currentSession={currentSession}
    />
  );
}
it("presenta metadatos aproximados informados y nulos sin inferir IP, ubicación ni identidad", async () => {
  vi.spyOn(profileApi, "sessions").mockResolvedValue({
    count: 2,
    next: null,
    previous: null,
    results: [
      {
        ...session,
        browser_family: "chrome",
        os_family: "windows",
        device_type: "desktop",
        ip_address: "192.0.2.1",
      },
      {
        ...session,
        id: "null-metadata",
        alias: "Sin datos",
        is_current: false,
      },
    ],
  });
  render(own());
  const current = (
    await screen.findByRole("checkbox", { name: "Equipo sintético" })
  ).closest("li")!;
  expect(within(current).getByText("Chrome · Windows")).toBeTruthy();
  expect(within(current).getByText("Ordenador · aproximado")).toBeTruthy();
  expect(within(current).getByText("192.0.2.1")).toBeTruthy();
  expect(within(current).getByText("Esta sesión")).toBeTruthy();
  expect(
    within(current).getByText("Vigencia y límites").closest("details")?.open,
  ).toBe(false);
  const unknown = screen
    .getByRole("checkbox", { name: "Sin datos" })
    .closest("li")!;
  expect(
    within(unknown).getByText(
      "Navegador no disponible · Sistema no disponible",
    ),
  ).toBeTruthy();
  expect(within(unknown).getAllByText("No disponible")).toHaveLength(2);
  expect(within(unknown).queryByText("Límite por inactividad")).toBeNull();
});
it("el cierre por fila usa la confirmación existente y revoca sólo la sesión indicada", async () => {
  const other = {
    ...session,
    id: "22222222-2222-4222-8222-222222222222",
    is_current: false,
  };
  vi.spyOn(profileApi, "sessions")
    .mockResolvedValueOnce({
      count: 1,
      next: null,
      previous: null,
      results: [other],
    })
    .mockResolvedValue(emptyPage);
  const revoke = vi.spyOn(profileApi, "revokeSelected").mockResolvedValue({
    requested: 1,
    revoked: 1,
    already_closed: 0,
    current_revoked: false,
  });
  render(own());
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Cerrar sesión Equipo sintético",
    }),
  );
  const dialog = screen.getByRole("dialog", {
    name: "Revisar cierre de sesiones propias",
  });
  expect(revoke).not.toHaveBeenCalled();
  await userEvent.click(within(dialog).getByRole("checkbox"));
  await userEvent.click(
    within(dialog).getByRole("button", {
      name: "Confirmar cierre seleccionado",
    }),
  );
  await waitFor(() =>
    expect(revoke).toHaveBeenCalledWith({
      session_ids: [other.id],
      include_current: false,
      confirm: true,
    }),
  );
  await screen.findByText("No hay sesiones propias para mostrar.");
});
it("la lista vacía conserva el bloque de carga y no ofrece filas ni cierres por fila", async () => {
  let done!: (value: typeof emptyPage) => void;
  vi.spyOn(profileApi, "sessions").mockImplementation(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  render(own());
  const feedback = screen
    .getByRole("status")
    .closest(".security-load-feedback");
  await waitFor(() => expect(done).toBeTypeOf("function"));
  await act(async () => done(emptyPage));
  expect(
    screen.getByText("No hay sesiones propias para mostrar."),
  ).toBeTruthy();
  expect(feedback?.isConnected).toBe(true);
  expect(screen.queryByRole("button", { name: /^Cerrar sesión / })).toBeNull();
});
it.each([401, 403])(
  "una denegación %s descarta filas y alias pendientes",
  async (status) => {
    vi.spyOn(profileApi, "sessions")
      .mockResolvedValueOnce({
        count: 2,
        next: "?page=2",
        previous: null,
        results: [session],
      })
      .mockRejectedValueOnce(new ApiError(status, "permission_denied"));
    render(own());
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Editar alias de Equipo sintético",
      }),
    );
    await userEvent.type(
      screen.getByLabelText("Alias de esta sesión (opcional)"),
      " Pendiente",
    );
    await userEvent.click(screen.getByRole("button", { name: "Siguiente" }));
    await screen.findByRole("alert");
    expect(
      screen.queryByRole("checkbox", { name: "Equipo sintético" }),
    ).toBeNull();
    expect(
      screen.queryByLabelText("Alias de esta sesión (opcional)"),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Reintentar sesiones" }),
    ).toBeNull();
  },
);
it("cambiar contexto y generación retira selección, alias, confirmación y respuestas pendientes", async () => {
  let pending!: (value: {
    count: number;
    next: null;
    previous: null;
    results: (typeof session)[];
  }) => void;
  const load = vi
    .spyOn(profileApi, "sessions")
    .mockResolvedValueOnce({
      count: 1,
      next: null,
      previous: null,
      results: [session],
    })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          pending = resolve;
        }),
    )
    .mockResolvedValue(emptyPage);
  const generation = vi.spyOn(api, "sessionGeneration").mockReturnValue(100);
  const view = render(own("person-a"));
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Editar alias de Equipo sintético",
    }),
  );
  await userEvent.type(
    screen.getByLabelText("Alias de esta sesión (opcional)"),
    " Pendiente",
  );
  await userEvent.click(
    screen.getByRole("checkbox", { name: "Equipo sintético" }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Revisar cierre de sesiones" }),
  );
  expect(screen.getByRole("dialog")).toBeTruthy();
  view.rerender(own("person-b"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByLabelText("Alias de esta sesión (opcional)")).toBeNull();
  expect(screen.queryByText("Equipo sintético")).toBeNull();
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  generation.mockReturnValue(101);
  view.rerender(own("person-b"));
  await screen.findByText("No hay sesiones propias para mostrar.");
  await act(async () =>
    pending({ count: 1, next: null, previous: null, results: [session] }),
  );
  expect(screen.queryByText("Equipo sintético")).toBeNull();
});
