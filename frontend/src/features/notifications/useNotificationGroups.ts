import { useEffect, useState } from "react";
import { useLoad } from "../../shared/hooks/useLoad";
import { notificationsApi, type NotificationReadStatus } from "./api";
import type { components } from "../../contract";
type Page = components["schemas"]["NotificationGroupsPage"];
export function useNotificationGroups(
  scope: string,
  readStatus: NotificationReadStatus,
  revision: number,
  enabled: boolean,
) {
  const context = JSON.stringify([scope, readStatus, revision, enabled]);
  const [position, setPosition] = useState({ context, page: 1 });
  const page = position.context === context ? position.page : 1;
  const [history, setHistory] = useState<{
    context: string;
    pages: Record<number, Page>;
  }>({ context, pages: {} });
  const loaded = useLoad(
    JSON.stringify(["notification-groups", context, page]),
    (signal) =>
      enabled
        ? notificationsApi.groups(page, readStatus, signal)
        : Promise.resolve(undefined),
  );
  useEffect(() => {
    if (loaded.denied || loaded.status === 404) {
      setHistory({ context, pages: {} });
      return;
    }
    if (!loaded.data || loaded.busy || loaded.error) return;
    const data = loaded.data;
    setHistory((previous) => {
      if (previous.context === context && previous.pages[page] === data)
        return previous;
      const pages = {
        ...(previous.context === context && page !== 1 ? previous.pages : {}),
        [page]: data,
      };
      const keys = Object.keys(pages)
        .map(Number)
        .sort((a, b) => a - b);
      while (keys.length > 3) delete pages[keys.shift()!];
      return { context, pages };
    });
  }, [
    context,
    page,
    loaded.data,
    loaded.busy,
    loaded.error,
    loaded.denied,
    loaded.status,
  ]);
  const items =
    !loaded.denied &&
    !loaded.busy &&
    !loaded.error &&
    history.context === context
      ? [
          ...new Map(
            Object.values(history.pages)
              .flatMap((value) => value.results)
              .map((item) => [item.id, item]),
          ).values(),
        ]
      : [];
  return {
    items,
    busy: enabled && loaded.busy,
    error: loaded.error,
    hasMore: !!loaded.data?.next,
    count: loaded.data?.count,
    unreadCount: loaded.data?.unread_count,
    loadMore: () => {
      if (!loaded.busy && loaded.data?.next)
        setPosition({ context, page: page + 1 });
    },
    refresh: () => {
      setPosition({ context, page: 1 });
      setHistory({ context, pages: {} });
      loaded.reload();
    },
  };
}
