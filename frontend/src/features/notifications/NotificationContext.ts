import { createContext, useContext } from "react";
import type { NotificationItem, NotificationReadStatus } from "./api";
export type NotificationState = {
  readStatus: NotificationReadStatus;
  setReadStatus: (status: NotificationReadStatus) => void;
  items: NotificationItem[];
  unreadCount?: number;
  count?: number;
  busy: boolean;
  writing: boolean;
  error: string;
  announcement: string;
  revision?: number;
  hasMore: boolean;
  refresh: (force?: boolean) => Promise<void>;
  loadMore: () => Promise<void>;
  readOne: (id: string) => Promise<void>;
  readAll: () => Promise<void>;
  refreshAfterOperation: (message: string) => Promise<void>;
};
export const NotificationContext = createContext<NotificationState | null>(
  null,
);
export function useNotifications() {
  const value = useContext(NotificationContext);
  if (!value) throw new Error("NotificationsProvider requerido");
  return value;
}
