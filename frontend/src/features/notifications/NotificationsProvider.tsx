import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api, ApiError, errorOf } from "../../shared/api/accessClient";
import {
  notificationsApi,
  type NotificationsPage,
  type NotificationReadStatus,
} from "./api";
import { NotificationContext } from "./NotificationContext";
import { watchNotificationUpdates } from "./notificationUpdates";
import { NotificationPreferencesProvider } from "./NotificationPreferences";
type Snapshot = {
  readStatus: NotificationReadStatus;
  context: string;
  generation: number;
  pages: Record<number, NotificationsPage>;
  lastPage: number;
  count?: number;
  unreadCount?: number;
  busy: boolean;
  writing: boolean;
  error: string;
  announcement: string;
};
const fresh = (
  context: string,
  readStatus: NotificationReadStatus = "unread",
): Snapshot => ({
  readStatus,
  context,
  generation: api.sessionGeneration(),
  pages: {},
  lastPage: 0,
  busy: false,
  writing: false,
  error: "",
  announcement: "",
});
export function NotificationsProvider({
  children,
  contextKey,
  active,
}: {
  children: ReactNode;
  contextKey: string;
  active: boolean;
}) {
  const [state, setState] = useState(() => fresh(contextKey));
  const [readStatus, setReadStatus] =
    useState<NotificationReadStatus>("unread");
  const selected = useRef<NotificationReadStatus>("unread");
  const current = useRef(contextKey);
  const snapshot = useRef(state);
  const request = useRef<AbortController | undefined>(undefined);
  const pending = useRef<Promise<void> | undefined>(undefined);
  const mutation = useRef<Promise<void> | undefined>(undefined);
  const serial = useRef(0);
  const authority = useRef(0);
  const lastCheck = useRef(-Infinity);
  useLayoutEffect(() => {
    snapshot.current = state;
  }, [state]);
  useLayoutEffect(() => {
    current.current = contextKey;
    authority.current++;
    request.current?.abort();
    serial.current++;
    pending.current = undefined;
    mutation.current = undefined;
    lastCheck.current = -Infinity;
    selected.current = "unread";
    setReadStatus("unread");
    const initial = fresh(contextKey);
    snapshot.current = initial;
    setState(initial);
    return () => {
      current.current = "";
      request.current?.abort();
    };
  }, [contextKey, active]);
  const visible =
    active &&
    state.context === contextKey &&
    state.readStatus === readStatus &&
    state.generation === api.sessionGeneration()
      ? state
      : fresh(contextKey);
  const fetchPage = useCallback(
    (page: number, reset: boolean, force = false): Promise<void> => {
      if (!active || current.current !== contextKey) return Promise.resolve();
      // Revalidate only after the write commits; an older GET must never undo it.
      if (mutation.current) {
        const epoch = authority.current;
        return mutation.current.then(() => {
          if (epoch === authority.current) return fetchPage(page, reset, force);
        });
      }
      if (!force && pending.current) return pending.current;
      if (
        !force &&
        page === 1 &&
        snapshot.current.lastPage &&
        Date.now() - lastCheck.current < 15_000
      )
        return Promise.resolve();
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      const ticket = ++serial.current;
      const generation = api.sessionGeneration();
      const status = selected.current;
      const live = () =>
        !controller.signal.aborted &&
        current.current === contextKey &&
        ticket === serial.current &&
        status === selected.current &&
        generation === api.sessionGeneration();
      setState((previous) => ({ ...previous, busy: true, error: "" }));
      const operation = (async () => {
        try {
          const result = await notificationsApi.list(
            page,
            controller.signal,
            status,
          );
          if (!live()) return;
          lastCheck.current = Date.now();
          setState((previous) => {
            const pages = reset
              ? { [page]: result }
              : { ...previous.pages, [page]: result };
            const keys = Object.keys(pages)
              .map(Number)
              .sort((a, b) => a - b);
            while (keys.length > 3) delete pages[keys.shift()!];
            return {
              ...previous,
              context: contextKey,
              readStatus: status,
              generation,
              pages,
              lastPage: page,
              count: result.count,
              unreadCount: result.unread_count,
              busy: false,
              error: "",
            };
          });
        } catch (error) {
          if (
            current.current !== contextKey ||
            controller.signal.aborted ||
            ticket !== serial.current
          )
            return;
          if (error instanceof ApiError && [401, 403].includes(error.status)) {
            const cleared = {
              ...fresh(contextKey, selected.current),
              error: errorOf(error),
            };
            snapshot.current = cleared;
            setState(cleared);
          } else if (live())
            setState((previous) => ({
              ...previous,
              busy: false,
              error: errorOf(error),
            }));
          throw error;
        } finally {
          if (ticket === serial.current) pending.current = undefined;
        }
      })();
      pending.current = operation;
      return operation;
    },
    [active, contextKey],
  );
  const refresh = useCallback(
    (force = false) => fetchPage(1, true, force),
    [fetchPage],
  );
  const selectStatus = useCallback(
    (status: NotificationReadStatus) => {
      if (!active || current.current !== contextKey) return;
      if (selected.current === status) return;
      selected.current = status;
      setReadStatus(status);
      request.current?.abort();
      serial.current++;
      pending.current = undefined;
      lastCheck.current = -Infinity;
      const next = {
        ...fresh(contextKey, status),
        unreadCount: snapshot.current.unreadCount,
        writing: !!mutation.current,
      };
      snapshot.current = next;
      setState(next);
      void refresh(true).catch(() => {});
    },
    [active, contextKey, refresh],
  );
  useEffect(() => {
    if (!active) return;
    return watchNotificationUpdates(
      () => refresh(true),
      () => {
        if (current.current !== contextKey) return;
        request.current?.abort();
        authority.current++;
        serial.current++;
        pending.current = undefined;
        const cleared = {
          ...fresh(contextKey, selected.current),
          error: errorOf(new ApiError(403, "permission_denied")),
        };
        snapshot.current = cleared;
        setState(cleared);
      },
    );
  }, [active, contextKey, refresh]);
  useEffect(() => {
    if (!active) return;
    void refresh().catch(() => {});
    const focus = () => {
      if (document.visibilityState !== "hidden") void refresh().catch(() => {});
    };
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    return () => {
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", focus);
    };
  }, [active, refresh]);
  const loadMore = useCallback(
    () =>
      fetchPage(snapshot.current.lastPage + 1, snapshot.current.lastPage === 0),
    [fetchPage],
  );
  const mark = useCallback(
    async (id?: string) => {
      if (!active || current.current !== contextKey || mutation.current) return;
      const generation = api.sessionGeneration();
      const epoch = authority.current;
      const live = () =>
        current.current === contextKey &&
        epoch === authority.current &&
        generation === api.sessionGeneration();
      let release!: () => void;
      const writing = new Promise<void>((resolve) => {
        release = resolve;
      });
      let committed = false;
      mutation.current = writing;
      request.current?.abort();
      serial.current++;
      pending.current = undefined;
      setState((previous) => ({
        ...previous,
        writing: true,
        busy: false,
        error: "",
      }));
      try {
        if (id) {
          const result = await notificationsApi.read(id);
          if (!live()) return;
          committed = true;
          setState((previous) => ({
            ...previous,
            unreadCount: result.unread_count,
            count:
              previous.readStatus === "unread"
                ? result.unread_count
                : previous.count,
            lastPage: previous.readStatus === "unread" ? 0 : previous.lastPage,
            pages: Object.fromEntries(
              Object.entries(previous.pages).map(([page, value]) => [
                page,
                {
                  ...value,
                  results:
                    previous.readStatus === "unread"
                      ? value.results.filter((item) => item.id !== id)
                      : value.results.map((item) =>
                          item.id === id ? result.notification : item,
                        ),
                },
              ]),
            ),
          }));
          if (selected.current === "unread") {
            if (mutation.current === writing) mutation.current = undefined;
            release();
            await refresh(true);
          }
        } else {
          const result = await notificationsApi.readAll();
          if (!live()) return;
          committed = true;
          snapshot.current = {
            ...snapshot.current,
            unreadCount: result.unread_count,
            count:
              snapshot.current.readStatus === "unread"
                ? result.unread_count
                : snapshot.current.count,
            pages: {},
            lastPage: 0,
          };
          setState((previous) => ({
            ...previous,
            unreadCount: result.unread_count,
            count:
              previous.readStatus === "unread"
                ? result.unread_count
                : previous.count,
            pages: {},
            lastPage: 0,
          }));
          if (mutation.current === writing) mutation.current = undefined;
          release();
          await refresh(true);
        }
        if (live())
          setState((previous) => ({
            ...previous,
            announcement: id
              ? "Notificación marcada como leída."
              : "Notificaciones marcadas como leídas.",
          }));
      } catch (error) {
        if (!live()) return;
        if (error instanceof ApiError && [401, 403].includes(error.status))
          setState({
            ...fresh(contextKey, selected.current),
            error: errorOf(error),
          });
        else if (live())
          setState((previous) => ({
            ...previous,
            error: committed
              ? `${id ? "La notificación se marcó como leída" : "Las notificaciones se marcaron como leídas"}, pero no pudimos actualizar la bandeja. Reintenta la consulta; no repitas el marcado.`
              : errorOf(error),
          }));
      } finally {
        if (mutation.current === writing) mutation.current = undefined;
        release();
        if (live()) setState((previous) => ({ ...previous, writing: false }));
      }
    },
    [active, contextKey, refresh],
  );
  const refreshAfterOperation = useCallback(
    async (message: string) => {
      if (current.current !== contextKey || !active) return;
      setState((previous) => ({ ...previous, announcement: message }));
      await refresh(true);
    },
    [active, contextKey, refresh],
  );
  const items = [
    ...new Map(
      Object.values(visible.pages)
        .flatMap((page) => page.results)
        .map((item) => [item.id, item]),
    ).values(),
  ].sort(
    (a, b) =>
      b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id),
  );
  return (
    <NotificationPreferencesProvider
      active={active}
      contextKey={contextKey}
      onSaved={() => refresh(true)}
    >
      <NotificationContext.Provider
        value={{
          readStatus,
          setReadStatus: selectStatus,
          items,
          unreadCount: visible.unreadCount,
          count: visible.count,
          busy: visible.busy,
          writing: visible.writing,
          error: visible.error,
          announcement: visible.announcement,
          revision: serial.current,
          hasMore: (visible.count ?? 0) > visible.lastPage * 20,
          refresh,
          loadMore,
          readOne: (id) => mark(id),
          readAll: () => mark(),
          refreshAfterOperation,
        }}
      >
        {children}
      </NotificationContext.Provider>
    </NotificationPreferencesProvider>
  );
}
