// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { NotificationBell } from "./NotificationBell";
import { NotificationsProvider } from "./NotificationsProvider";
import { notificationsApi, type NotificationsPage } from "./api";
import { api, ApiError } from "../../shared/api/accessClient";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  api.clear();
});
const item = {
  id: "n1",
  kind: "profile.updated" as const,
  title: "Perfil actualizado",
  message: "Cambios guardados",
  target_url: "/profile" as const,
  created_at: "2026-10-14T15:00:00Z",
  master_context: null,
  read_at: null,
};
const page: NotificationsPage = {
  count: 1,
  unread_count: 1,
  next: null,
  previous: null,
  results: [item],
};
const empty: NotificationsPage = {
  count: 0,
  unread_count: 0,
  next: null,
  previous: null,
  results: [],
};
const view = (contextKey = "actor", active = true) => (
  <MemoryRouter>
    <NotificationsProvider active={active} contextKey={contextKey}>
      <NotificationBell />
    </NotificationsProvider>
  </MemoryRouter>
);
it("presenta Invitación solicitada y retira su CTA al perder acceso a Usuarios", async () => {
  vi.spyOn(notificationsApi, "list").mockResolvedValue({
    ...page,
    results: [
      {
        ...item,
        kind: "invitation.requested",
        title: "Invitación solicitada",
        message: "La invitación se ha solicitado.",
        target_url: "/users",
      },
    ],
  });
  const renderView = (allowed: boolean) => (
    <MemoryRouter>
      <NotificationsProvider active contextKey="inviter">
        <NotificationBell canViewUsers={allowed} />
      </NotificationsProvider>
    </MemoryRouter>
  );
  const result = render(renderView(true));
  await userEvent.click(screen.getByRole("button", { name: "Notificaciones" }));
  await screen.findByText("Invitación solicitada");
  expect(
    screen.getByRole("link", { name: "Ver Usuarios" }).getAttribute("href"),
  ).toBe("/users");
  result.rerender(renderView(false));
  expect(screen.queryByRole("link", { name: "Ver Usuarios" })).toBeNull();
});
it("encuentra un pendiente antiguo por filtro de servidor sin recorrer el historial", async () => {
  const old = {
    ...item,
    id: "antiguo",
    title: "Pendiente antiguo",
    created_at: "2025-01-01T10:00:00Z",
  };
  const list = vi
    .spyOn(notificationsApi, "list")
    .mockImplementation(async (_page, _signal, status) =>
      status === "unread"
        ? { ...page, results: [old] }
        : {
            ...page,
            count: 100,
            next: "siguiente",
            results: Array.from({ length: 20 }, (_, index) => ({
              ...item,
              id: `nuevo-${index}`,
              master_context: null,
              read_at: "2026-10-14T16:00:00Z",
            })),
          },
    );
  render(view());
  await screen.findByLabelText("1 sin leer");
  await userEvent.click(screen.getByRole("button", { name: "Notificaciones" }));
  await screen.findByText("Pendiente antiguo");
  expect(list).toHaveBeenCalledOnce();
  await userEvent.click(screen.getByRole("tab", { name: "Todas" }));
  await screen.findAllByText("Leída");
  expect(screen.queryByText("Pendiente antiguo")).toBeNull();
  await userEvent.click(screen.getByRole("tab", { name: "Pendientes" }));
  await screen.findByText("Pendiente antiguo");
  expect(list.mock.calls.map((call) => [call[0], call[2]])).toEqual([
    [1, "unread"],
    [1, "all"],
    [1, "unread"],
  ]);
});
it.each(["one", "all"] as const)(
  "consulta pendientes al servidor, marca %s y conserva historia en Todas con teclado",
  async (mode) => {
    let read = false;
    const list = vi
      .spyOn(notificationsApi, "list")
      .mockImplementation(async (_page, _signal, status) => ({
        count: status === "unread" && read ? 0 : 1,
        unread_count: read ? 0 : 1,
        next: null,
        previous: null,
        results:
          status === "unread" && read
            ? []
            : [{ ...item, read_at: read ? "2026-10-14T16:00:00Z" : null }],
      }));
    const markOne = vi
      .spyOn(notificationsApi, "read")
      .mockImplementation(async () => {
        read = true;
        return {
          notification: { ...item, read_at: "2026-10-14T16:00:00Z" },
          unread_count: 0,
        };
      });
    const markAll = vi
      .spyOn(notificationsApi, "readAll")
      .mockImplementation(async () => {
        read = true;
        return { updated_count: 1, unread_count: 0 };
      });
    render(view());
    await screen.findByLabelText("1 sin leer");
    const trigger = screen.getByRole("button", { name: "Notificaciones" });
    await userEvent.click(trigger);
    await screen.findByText(item.title);
    expect(
      screen
        .getByRole("tab", { name: "Pendientes" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(list.mock.calls[0][2]).toBe("unread");
    expect(document.querySelector("time")?.dateTime).toBe(item.created_at);
    expect(trigger.classList.contains("is-active")).toBe(true);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(list).toHaveBeenCalledTimes(1);
    await userEvent.click(
      screen.getByRole("button", {
        name: mode === "one" ? "Marcar como leída" : "Marcar todas como leídas",
      }),
    );
    await screen.findByText("No tienes notificaciones pendientes");
    expect(screen.queryByText(item.title)).toBeNull();
    expect(screen.queryByLabelText("1 sin leer")).toBeNull();
    expect(mode === "one" ? markOne : markAll).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole("tab", { name: "Pendientes" }));
    await userEvent.keyboard("{ArrowRight}");
    await screen.findByText("Leída");
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "Todas" }),
    );
    expect(list.mock.calls.at(-1)?.[2]).toBe("all");
    expect(
      screen.getByRole("link", { name: "Ver perfil" }).getAttribute("href"),
    ).toBe("/profile");
    await userEvent.keyboard("{Escape}");
    expect(document.activeElement).toBe(trigger);
    expect(trigger.classList.contains("is-active")).toBe(false);
    await userEvent.click(trigger);
    await screen.findByText("No tienes notificaciones pendientes");
    expect(
      screen
        .getByRole("tab", { name: "Pendientes" })
        .getAttribute("aria-selected"),
    ).toBe("true");
  },
);
it("distingue error/vacío y limpia la bandeja ante actor/logout/403", async () => {
  const list = vi
    .spyOn(notificationsApi, "list")
    .mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new ApiError(403, "permission_denied"))
    .mockResolvedValue(empty);
  const { rerender } = render(view());
  await screen.findByLabelText("1 sin leer");
  await userEvent.click(screen.getByRole("button", { name: "Notificaciones" }));
  await act(async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16000);
    window.dispatchEvent(new Event("focus"));
  });
  await screen.findByRole("button", { name: "Reintentar notificaciones" });
  expect(screen.queryByText(item.title)).toBeNull();
  expect(screen.queryByLabelText("1 sin leer")).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Reintentar notificaciones" }),
  );
  await screen.findByText("No tienes notificaciones pendientes");
  rerender(view("otro"));
  expect(screen.queryByText(item.title)).toBeNull();
  await waitFor(() => expect(list).toHaveBeenCalledTimes(4));
  rerender(view("otro", false));
  expect(screen.queryByText(item.title)).toBeNull();
});
it("mantiene el panel dentro de una pantalla estrecha y ancla la flecha a la campana", async () => {
  vi.spyOn(notificationsApi, "list").mockResolvedValue(empty);
  vi.stubGlobal("innerWidth", 360);
  render(view());
  const trigger = screen.getByRole("button", { name: "Notificaciones" });
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
    left: 270,
    right: 306,
    top: 12,
    bottom: 48,
    width: 36,
    height: 36,
  } as DOMRect);
  await userEvent.click(trigger);
  const panel = screen.getByRole("dialog", { name: "Notificaciones" });
  expect(parseFloat(panel.style.left)).toBeGreaterThanOrEqual(16);
  expect(
    parseFloat(panel.style.left) + parseFloat(panel.style.width),
  ).toBeLessThanOrEqual(344);
  expect(
    parseFloat(panel.style.left) +
      parseFloat(panel.style.getPropertyValue("--notification-arrow-left")),
  ).toBe(288);
});
it("muestra contexto autorizado de publicación y enlace de versión sin consultas por aviso", async () => {
  const master = "11111111-1111-4111-8111-111111111111";
  const version = "22222222-2222-4222-8222-222222222222";
  const read = vi.spyOn(notificationsApi, "list").mockResolvedValue({
    ...page,
    results: [
      {
        ...item,
        kind: "master.published",
        target_url: `/masters/${master}/versions/${version}`,
        master_context: {
          master_id: master,
          master_name: "Maestra sintética",
          period: "2026-10",
          version_id: version,
        },
      },
    ],
  });
  render(view());
  await userEvent.click(screen.getByRole("button", { name: /Notificaciones/ }));
  await screen.findByText("Maestra sintética · Periodo 2026-10");
  expect(
    screen.getByRole("link", { name: "Ver versión" }).getAttribute("href"),
  ).toBe(`/masters/${master}/versions/${version}`);
  expect(read).toHaveBeenCalledOnce();
});
