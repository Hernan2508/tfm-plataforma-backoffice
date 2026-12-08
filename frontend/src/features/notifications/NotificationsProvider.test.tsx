// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { NotificationsProvider } from "./NotificationsProvider";
import {
  useNotifications,
  type NotificationState,
} from "./NotificationContext";
import { notificationsApi, type NotificationsPage } from "./api";
import { api, ApiError } from "../../shared/api/accessClient";
import { useProfileNotifications } from "./public";
import * as updates from "./notificationUpdates";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it("una revocación descarta el PATCH que llega tarde sin repoblar la bandeja", async () => {
  let revoke!: () => void;
  vi.spyOn(updates, "watchNotificationUpdates").mockImplementation(
    (_refresh, onRevoked) => {
      revoke = onRevoked;
      return () => {};
    },
  );
  const item = {
    id: "revoked",
    kind: "profile.updated" as const,
    title: "Privado",
    message: "Sintético",
    target_url: "/profile" as const,
    created_at: "2026-10-21T10:00:00Z",
    master_context: null,
    read_at: null,
  };
  vi.spyOn(notificationsApi, "list").mockResolvedValue({
    count: 1,
    unread_count: 1,
    next: null,
    previous: null,
    results: [item],
  });
  let finish!: (
    value: Awaited<ReturnType<typeof notificationsApi.read>>,
  ) => void;
  vi.spyOn(notificationsApi, "read").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  let inbox!: NotificationState;
  function Probe() {
    inbox = useNotifications();
    return <span>{inbox.items[0]?.title ?? "vacío"}</span>;
  }
  render(
    <NotificationsProvider active contextKey="revocation">
      <Probe />
    </NotificationsProvider>,
  );
  await screen.findByText("Privado");
  let pending!: Promise<void>;
  let deferredRead!: Promise<void>;
  await act(async () => {
    pending = inbox.readOne(item.id);
    deferredRead = inbox.refresh(true);
  });
  await act(async () => revoke());
  expect(inbox.items).toHaveLength(0);
  await act(async () => {
    finish({
      notification: { ...item, read_at: "2026-10-21T10:01:00Z" },
      unread_count: 0,
    });
    await pending;
    await deferredRead;
  });
  expect(inbox.items).toHaveLength(0);
  expect(screen.queryByText("Privado")).toBeNull();
  expect(notificationsApi.list).toHaveBeenCalledTimes(1);
});
it("conserva un pendiente si falla PATCH y no lo restaura si el guardado termina pero falla GET", async () => {
  const item = {
    id: "n1",
    kind: "profile.updated" as const,
    title: "Pendiente propio",
    message: "Sintético",
    target_url: "/profile" as const,
    created_at: "2026-10-14T10:00:00Z",
    master_context: null,
    read_at: null,
  };
  const list = vi
    .spyOn(notificationsApi, "list")
    .mockResolvedValueOnce({
      count: 1,
      unread_count: 1,
      next: null,
      previous: null,
      results: [item],
    })
    .mockRejectedValueOnce(new ApiError(503, "service_unavailable"));
  const read = vi
    .spyOn(notificationsApi, "read")
    .mockRejectedValueOnce(new ApiError(404, "not_found"))
    .mockResolvedValueOnce({
      notification: { ...item, read_at: "2026-10-14T11:00:00Z" },
      unread_count: 0,
    });
  let inbox!: NotificationState;
  function Probe() {
    inbox = useNotifications();
    return <span>{inbox.items[0]?.title ?? "vacío"}</span>;
  }
  render(
    <NotificationsProvider active contextKey="fallos">
      <Probe />
    </NotificationsProvider>,
  );
  await screen.findByText("Pendiente propio");
  await act(async () => inbox.readOne("n1"));
  expect(inbox.items).toHaveLength(1);
  expect(inbox.unreadCount).toBe(1);
  expect(inbox.error).not.toBe("");
  await act(async () => inbox.readOne("n1"));
  expect(inbox.items).toHaveLength(0);
  expect(inbox.unreadCount).toBe(0);
  expect(inbox.error).toContain("se marcó como leída");
  expect(read).toHaveBeenCalledTimes(2);
  expect(list).toHaveBeenCalledTimes(2);
});
it("marcado global guardado con recarga fallida reinicia cursor y no omite recientes", async () => {
  const page: NotificationsPage = {
    count: 50,
    unread_count: 50,
    next: "más",
    previous: null,
    results: [],
  };
  const list = vi
    .spyOn(notificationsApi, "list")
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new ApiError(503, "service_unavailable"))
    .mockResolvedValue({ ...page, unread_count: 0 });
  const all = vi
    .spyOn(notificationsApi, "readAll")
    .mockResolvedValue({ updated_count: 50, unread_count: 0 });
  let inbox!: NotificationState;
  function Probe() {
    inbox = useNotifications();
    return <span>{inbox.count ?? "cargando"}</span>;
  }
  render(
    <NotificationsProvider active contextKey="marcado">
      <Probe />
    </NotificationsProvider>,
  );
  await screen.findByText("50");
  await act(async () => inbox.loadMore());
  await act(async () => inbox.readAll());
  expect(inbox.error).toContain("se marcaron como leídas");
  expect(inbox.unreadCount).toBe(0);
  await act(async () => inbox.loadMore());
  expect(list.mock.calls.map((call) => call[0])).toEqual([1, 2, 1, 1]);
  expect(all).toHaveBeenCalledOnce();
});
it("pagina de veinte en veinte, limita caché a sesenta y expone solo refresco a perfil", async () => {
  const list = vi
    .spyOn(notificationsApi, "list")
    .mockImplementation(async (page = 1) => ({
      count: 80,
      unread_count: 80,
      next: page < 4 ? "siguiente" : null,
      previous: page > 1 ? "anterior" : null,
      results: Array.from({ length: 20 }, (_, index) => ({
        id: `${page}-${index}`,
        kind: "profile.updated" as const,
        title: "Aviso",
        message: "Sintético",
        target_url: "/profile" as const,
        created_at: "2026-10-14T10:00:00Z",
        master_context: null,
        read_at: null,
      })),
    }));
  let inbox!: NotificationState;
  function Probe() {
    inbox = useNotifications();
    expect(Object.keys(useProfileNotifications())).toEqual([
      "refreshAfterOperation",
    ]);
    return <span>{inbox.items.length}</span>;
  }
  render(
    <NotificationsProvider active contextKey="paginas">
      <Probe />
    </NotificationsProvider>,
  );
  await screen.findByText("20");
  await act(async () => inbox.loadMore());
  await act(async () => inbox.loadMore());
  await act(async () => inbox.loadMore());
  expect(inbox.items).toHaveLength(60);
  expect(inbox.items.some((item) => item.id.startsWith("1-"))).toBe(false);
  expect(inbox.hasMore).toBe(false);
  expect(list.mock.calls.map((call) => call[0])).toEqual([1, 2, 3, 4]);
});
it.each([401, 403])(
  "borra datos al recibir %s y descarta la respuesta tardía de otro actor",
  async (status) => {
    const oldPage: NotificationsPage = {
      count: 1,
      unread_count: 1,
      next: null,
      previous: null,
      results: [
        {
          id: "anterior",
          kind: "profile.updated",
          title: "Anterior",
          message: "Anterior",
          target_url: "/profile",
          created_at: "2026-10-14T10:00:00Z",
          master_context: null,
          read_at: null,
        },
      ],
    };
    let done!: (page: NotificationsPage) => void;
    const list = vi
      .spyOn(notificationsApi, "list")
      .mockResolvedValueOnce(oldPage)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            done = resolve;
          }),
      )
      .mockResolvedValue({
        count: 0,
        unread_count: 0,
        next: null,
        previous: null,
        results: [],
      });
    let inbox!: NotificationState;
    function Probe() {
      inbox = useNotifications();
      return <span>{inbox.items[0]?.title ?? "vacío"}</span>;
    }
    const view = (key: string) => (
      <NotificationsProvider active contextKey={key}>
        <Probe />
      </NotificationsProvider>
    );
    const { rerender } = render(view("a"));
    await screen.findByText("Anterior");
    const old = inbox;
    const all = vi
      .spyOn(notificationsApi, "readAll")
      .mockResolvedValue({ updated_count: 0, unread_count: 0 });
    let pending!: Promise<void>;
    await act(async () => {
      pending = inbox.refresh(true);
    });
    rerender(view("b"));
    await act(async () => {
      await old.readAll();
      old.setReadStatus("all");
    });
    expect(all).not.toHaveBeenCalled();
    expect(inbox.readStatus).toBe("unread");
    expect(screen.queryByText("Anterior")).toBeNull();
    await act(async () => {
      done(oldPage);
      await pending;
    });
    await screen.findByText("vacío");
    list.mockResolvedValueOnce(oldPage);
    await act(async () => inbox.refresh(true));
    await screen.findByText("Anterior");
    list.mockRejectedValueOnce(new ApiError(status, "permission_denied"));
    await act(async () => {
      await inbox.refresh(true).catch(() => {});
    });
    expect(inbox.items).toHaveLength(0);
    expect(inbox.unreadCount).toBeUndefined();
    expect(inbox.error).not.toBe("");
  },
);
it("difiere GET durante PATCH e ignora el GET anterior resuelto después del commit", async () => {
  const item = {
    id: "n1",
    kind: "profile.updated" as const,
    title: "Perfil actualizado",
    message: "Guardado",
    target_url: "/profile" as const,
    created_at: "2026-10-14T10:00:00Z",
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
  let staleDone!: (value: NotificationsPage) => void;
  let patchDone!: (
    value: Awaited<ReturnType<typeof notificationsApi.read>>,
  ) => void;
  const list = vi
    .spyOn(notificationsApi, "list")
    .mockResolvedValueOnce(page)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          staleDone = resolve;
        }),
    )
    .mockResolvedValue({
      ...page,
      count: 0,
      unread_count: 0,
      results: [],
    });
  vi.spyOn(notificationsApi, "read").mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        patchDone = resolve;
      }),
  );
  let value!: NotificationState;
  function Probe() {
    value = useNotifications();
    return (
      <span>
        {value.unreadCount}:{value.items[0]?.read_at ?? "pendiente"}
      </span>
    );
  }
  render(
    <NotificationsProvider active contextKey="actor">
      <Probe />
    </NotificationsProvider>,
  );
  await screen.findByText("1:pendiente");
  let stale!: Promise<void>;
  let write!: Promise<void>;
  let queued!: Promise<void>;
  await act(async () => {
    stale = value.refresh(true);
  });
  await act(async () => {
    write = value.readOne("n1");
    window.dispatchEvent(new Event("focus"));
    queued = value.refresh(true);
  });
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => {
    patchDone({
      notification: { ...item, read_at: "2026-10-14T11:00:00Z" },
      unread_count: 0,
    });
    await write;
    await queued;
  });
  await act(async () => {
    staleDone(page);
    await stale;
  });
  expect(screen.getByText("0:pendiente")).toBeTruthy();
  expect(value.items).toHaveLength(0);
});
