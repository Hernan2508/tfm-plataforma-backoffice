// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api, ApiError } from "../../shared/api/accessClient";
import {
  NotificationPreferencesProvider,
  NotificationPreferencesForm,
  useNotificationPreferences,
} from "./NotificationPreferences";
import { notificationsApi } from "./api";
import { useNotificationGroups } from "./useNotificationGroups";
import { MemoryRouter } from "react-router";
import { NotificationsProvider } from "./NotificationsProvider";
import { NotificationBell } from "./NotificationBell";
const preferences = {
  revision: 1,
  security_in_app: true as const,
  operational_email: false as const,
  preferences: {
    profile_updates: true,
    invitations: true,
    master_publications: true,
    grouping: false,
  },
};
it("proponer menos avisos conserva invitaciones y no guarda hasta confirmar", async () => {
  vi.spyOn(notificationsApi, "preferences").mockResolvedValue(preferences);
  const save = vi
    .spyOn(notificationsApi, "savePreferences")
    .mockResolvedValue({ ...preferences, revision: 2 });
  function Editor() {
    const state = useNotificationPreferences();
    return (
      <>
        <button onClick={state.load}>Cargar</button>
        <NotificationPreferencesForm />
      </>
    );
  }
  render(
    <NotificationPreferencesProvider
      active
      contextKey="preset-test"
      onSaved={async () => {}}
    >
      <Editor />
    </NotificationPreferencesProvider>,
  );
  await userEvent.click(screen.getByText("Cargar"));
  await userEvent.click(screen.getByText("Preferencias de notificaciones"));
  await userEvent.click(await screen.findByText("Reducir avisos informativos"));
  expect(save).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText("Guardar preferencias"));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      {
        expected_revision: 1,
        preferences: {
          profile_updates: false,
          invitations: true,
          master_publications: false,
          grouping: true,
        },
      },
      expect.any(AbortSignal),
    ),
  );
});
it("descartar y actualizar mantiene abierta la campana y vuelve a mostrar el checklist", async () => {
  let complete!: (value: typeof preferences) => void;
  const load = vi
    .spyOn(notificationsApi, "preferences")
    .mockResolvedValueOnce(preferences)
    .mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
  const save = vi.spyOn(notificationsApi, "savePreferences");
  vi.spyOn(notificationsApi, "list").mockResolvedValue({
    count: 0,
    unread_count: 0,
    next: null,
    previous: null,
    results: [],
  });
  render(
    <MemoryRouter>
      <NotificationsProvider active contextKey="actor">
        <NotificationBell />
      </NotificationsProvider>
    </MemoryRouter>,
  );
  const bell = screen.getByRole("button", { name: "Notificaciones" });
  await userEvent.click(bell);
  await userEvent.click(screen.getByText("Preferencias de notificaciones"));
  const grouping = await screen.findByRole("checkbox", {
    name: "Agrupar avisos por maestra y periodo",
  });
  await userEvent.click(grouping);
  await userEvent.click(
    screen.getByRole("button", { name: "Descartar y actualizar" }),
  );
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  expect(bell.getAttribute("aria-expanded")).toBe("true");
  await act(async () => complete(preferences));
  const reloaded = await screen.findByRole("checkbox", {
    name: "Agrupar avisos por maestra y periodo",
  });
  expect((reloaded as HTMLInputElement).checked).toBe(false);
  expect(bell.getAttribute("aria-expanded")).toBe("true");
  expect(save).not.toHaveBeenCalled();
});
it("la bandeja agrupada no usa identificadores de proyección para marcar un aviso", async () => {
  vi.spyOn(notificationsApi, "preferences").mockResolvedValue({
    ...preferences,
    preferences: { ...preferences.preferences, grouping: true },
  });
  vi.spyOn(notificationsApi, "list").mockResolvedValue({
    count: 8,
    unread_count: 5,
    next: null,
    previous: null,
    results: [],
  });
  vi.spyOn(notificationsApi, "groups").mockResolvedValue({
    count: 1,
    unread_count: 5,
    next: null,
    previous: null,
    results: [
      {
        id: "projection-not-notification-uuid",
        kind: "master.published",
        title: "Publicaciones agrupadas",
        count: 8,
        unread_count: 5,
        last_created_at: "2026-10-21T12:00:00Z",
        target_url: null,
        master_context: null,
      },
    ],
  });
  const read = vi.spyOn(notificationsApi, "read");
  render(
    <MemoryRouter>
      <NotificationsProvider active contextKey="actor">
        <NotificationBell />
      </NotificationsProvider>
    </MemoryRouter>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Notificaciones" }));
  await screen.findByText("Publicaciones agrupadas");
  expect(
    screen.getByText("8 avisos · 5 sin leer", { selector: "p" }),
  ).toBeTruthy();
  expect(screen.getByLabelText("5 sin leer").textContent).toBe("5");
  expect(
    screen.queryByRole("button", { name: "Marcar como leída" }),
  ).toBeNull();
  expect(read).not.toHaveBeenCalled();
});
afterEach(() => {
  cleanup();
  api.clear();
  vi.restoreAllMocks();
});
function Form() {
  const state = useNotificationPreferences();
  return (
    <>
      <button onClick={state.load}>Cargar</button>
      <NotificationPreferencesForm />
    </>
  );
}
it.each(["csrf_failed", "permission_denied"])(
  "preferencias403 %s conserva propuesta sólo con CSRF",
  async (code) => {
    const load = vi
      .spyOn(notificationsApi, "preferences")
      .mockResolvedValue(preferences);
    const save = vi
      .spyOn(notificationsApi, "savePreferences")
      .mockRejectedValueOnce(new ApiError(403, code))
      .mockImplementation(async (body) => ({
        ...preferences,
        revision: 2,
        preferences: body.preferences,
      }));
    const refresh = vi.fn().mockResolvedValue(undefined);
    render(
      <NotificationPreferencesProvider
        active
        contextKey="actor"
        onSaved={refresh}
      >
        <Form />
      </NotificationPreferencesProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Cargar" }));
    await userEvent.click(screen.getByText("Preferencias de notificaciones"));
    const grouping = await screen.findByRole("checkbox", {
      name: "Agrupar avisos por maestra y periodo",
    });
    await userEvent.click(grouping);
    if (code === "permission_denied")
      load.mockRejectedValue(new ApiError(403, "permission_denied"));
    await userEvent.click(
      screen.getByRole("button", { name: "Guardar preferencias" }),
    );
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    if (code === "permission_denied") {
      await waitFor(() => expect(screen.queryByRole("checkbox")).toBeNull());
      expect(refresh).not.toHaveBeenCalled();
    } else {
      await screen.findByRole("alert");
      expect((grouping as HTMLInputElement).checked).toBe(true);
      expect(load).toHaveBeenCalledTimes(1);
      expect(refresh).not.toHaveBeenCalled();
      await userEvent.click(
        screen.getByRole("button", { name: "Guardar preferencias" }),
      );
      await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
      expect(save.mock.calls[1][0]).toEqual(save.mock.calls[0][0]);
    }
  },
);
it("guarda cuatro opciones con CAS y mantiene seguridad inmutable", async () => {
  vi.spyOn(notificationsApi, "preferences").mockResolvedValue(preferences);
  const save = vi
    .spyOn(notificationsApi, "savePreferences")
    .mockImplementation(async (body) => ({
      ...preferences,
      revision: 2,
      preferences: body.preferences,
    }));
  const refresh = vi.fn().mockResolvedValue(undefined);
  render(
    <NotificationPreferencesProvider
      active
      contextKey="actor"
      onSaved={refresh}
    >
      <Form />
    </NotificationPreferencesProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Cargar" }));
  await userEvent.click(screen.getByText("Preferencias de notificaciones"));
  const grouping = await screen.findByRole("checkbox", {
    name: "Agrupar avisos por maestra y periodo",
  });
  await waitFor(() => expect(grouping.hasAttribute("disabled")).toBe(false));
  expect(screen.getAllByRole("checkbox")).toHaveLength(4);
  await userEvent.click(grouping);
  await userEvent.click(
    screen.getByRole("button", { name: /Guardar preferencias/ }),
  );
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0]).toEqual({
    expected_revision: 1,
    preferences: { ...preferences.preferences, grouping: true },
  });
  expect(refresh).toHaveBeenCalledTimes(1);
});
it("conflicto conserva propuesta y el cambio de actor no muestra datos anteriores", async () => {
  vi.spyOn(notificationsApi, "preferences").mockResolvedValue(preferences);
  const save = vi
    .spyOn(notificationsApi, "savePreferences")
    .mockRejectedValue(new ApiError(409, "conflict"));
  const view = (contextKey: string) => (
    <NotificationPreferencesProvider
      active
      contextKey={contextKey}
      onSaved={async () => {}}
    >
      <Form />
    </NotificationPreferencesProvider>
  );
  const rendered = render(view("actor-a"));
  await userEvent.click(screen.getByRole("button", { name: "Cargar" }));
  await userEvent.click(screen.getByText("Preferencias de notificaciones"));
  const grouping = await screen.findByRole("checkbox", {
    name: "Agrupar avisos por maestra y periodo",
  });
  await waitFor(() => expect(grouping.hasAttribute("disabled")).toBe(false));
  await userEvent.click(grouping);
  await userEvent.click(
    screen.getByRole("button", { name: /Guardar preferencias/ }),
  );
  await screen.findByText(/Las preferencias cambiaron en el servidor/);
  expect((grouping as HTMLInputElement).checked).toBe(true);
  expect(save).toHaveBeenCalledTimes(1);
  vi.spyOn(notificationsApi, "preferences").mockImplementation(
    () => new Promise(() => {}),
  );
  rendered.rerender(view("actor-b"));
  expect(screen.queryByRole("checkbox")).toBeNull();
});
it("grupos conservan total de avisos y retiran datos al denegar acceso", async () => {
  const load = vi.spyOn(notificationsApi, "groups").mockResolvedValue({
    count: 1,
    unread_count: 5,
    next: null,
    previous: null,
    results: [
      {
        id: "projection-hash",
        kind: "master.published",
        title: "Grupo sintético",
        count: 8,
        unread_count: 5,
        last_created_at: "",
        target_url: null,
        master_context: null,
      },
    ],
  });
  const { result, rerender } = renderHook(
    ({ revision }) => useNotificationGroups("actor", "all", revision, true),
    { initialProps: { revision: 1 } },
  );
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  expect(result.current.unreadCount).toBe(5);
  expect(result.current.count).toBe(1);
  load.mockRejectedValue(new ApiError(403, "permission_denied"));
  rerender({ revision: 2 });
  expect(result.current.items).toHaveLength(0);
  await waitFor(() => expect(result.current.error).toBeTruthy());
  expect(result.current.items).toHaveLength(0);
});
