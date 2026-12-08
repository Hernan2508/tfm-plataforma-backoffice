import { useDismissibleLayer } from "../../shared/ui/useDismissibleLayer";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { useNotifications } from "./NotificationContext";
import { UiIcon } from "../../shared/ui/UiIcon";
import { Tooltip } from "../../shared/ui/Tooltip";
import { useNotificationPosition } from "./useNotificationPosition";
import { notificationTarget } from "./notificationTarget";
import "./notifications.css";
import { notificationGroups, notificationTime } from "./notificationGroups";
import {
  NotificationPreferencesForm,
  useNotificationPreferences,
} from "./NotificationPreferences";
import { useNotificationGroups } from "./useNotificationGroups";
import { NotificationPurpose } from "./NotificationPurpose";

export function NotificationBell({
  canViewUsers = false,
}: {
  canViewUsers?: boolean;
}) {
  const inbox = useNotifications();
  const preferences = useNotificationPreferences();
  const [open, setOpen] = useState(false);
  const grouped = preferences.grouped;
  const groups = useNotificationGroups(
    preferences.scope,
    inbox.readStatus,
    inbox.revision ?? 0,
    open && grouped,
  );
  const tab = inbox.readStatus === "unread" ? "pending" : "all";
  const setTab = (value: "pending" | "all") =>
    inbox.setReadStatus(value === "pending" ? "unread" : "all");
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const id = useId();
  const pendingTab = useRef<HTMLButtonElement>(null);
  const allTab = useRef<HTMLButtonElement>(null);
  const position = useNotificationPosition(open, trigger);
  const items = inbox.items;
  const { pathname } = useLocation();
  useEffect(() => {
    setOpen(false);
  }, [pathname]);
  const close = useCallback(() => {
    setOpen(false);
    trigger.current?.focus();
  }, []);
  useDismissibleLayer(open, wrapper, closeButton, close);
  return (
    <div className="notifications" ref={wrapper}>
      <Tooltip text="Notificaciones">
        <button
          className={`shell-icon-button notification-trigger${open ? " is-active" : ""}`}
          title="Notificaciones"
          ref={trigger}
          aria-label="Notificaciones"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-haspopup="dialog"
          onClick={() => {
            if (!open) {
              preferences.load();
              setTab("pending");
              void inbox.refresh().catch(() => {});
            }
            setOpen((value) => !value);
          }}
        >
          <UiIcon key={open ? "open" : "closed"} name="bell" />
          {!!inbox.unreadCount && (
            <span
              className="notifications-count"
              aria-label={`${inbox.unreadCount} sin leer`}
            >
              {inbox.unreadCount}
            </span>
          )}
        </button>
      </Tooltip>
      <span className="sr-only" role="status" aria-live="polite">
        {inbox.announcement}
      </span>
      {open && (
        <section
          id={id}
          className="notifications-panel"
          style={position}
          role="dialog"
          aria-labelledby={`${id}-title`}
        >
          <header>
            <h2 id={`${id}-title`}>Notificaciones</h2>
            <button
              className="shell-icon-button"
              ref={closeButton}
              aria-label="Cerrar notificaciones"
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
              }}
            >
              <UiIcon name="close" />
            </button>
          </header>
          <div className="notifications-content">
            <div
              className="notification-tabs"
              role="tablist"
              aria-label="Filtrar notificaciones"
              onKeyDown={(event) => {
                if (
                  !["ArrowRight", "ArrowLeft", "Home", "End"].includes(
                    event.key,
                  )
                )
                  return;
                event.preventDefault();
                const next =
                  event.key === "Home"
                    ? "pending"
                    : event.key === "End"
                      ? "all"
                      : tab === "pending"
                        ? "all"
                        : "pending";
                setTab(next);
                (next === "pending" ? pendingTab : allTab).current?.focus();
              }}
            >
              <button
                ref={pendingTab}
                type="button"
                role="tab"
                id={`${id}-pending`}
                aria-selected={tab === "pending"}
                aria-controls={`${id}-history`}
                tabIndex={tab === "pending" ? 0 : -1}
                onClick={() => setTab("pending")}
              >
                Pendientes
              </button>
              <button
                ref={allTab}
                type="button"
                role="tab"
                id={`${id}-all`}
                aria-selected={tab === "all"}
                aria-controls={`${id}-history`}
                tabIndex={tab === "all" ? 0 : -1}
                onClick={() => setTab("all")}
              >
                Todas
              </button>
            </div>
            <div className="notifications-toolbar">
              {(inbox.count ?? 0) > 20 && (
                <button
                  className="secondary"
                  disabled={inbox.busy || inbox.writing}
                  onClick={() => void inbox.refresh(true).catch(() => {})}
                >
                  Volver a recientes
                </button>
              )}
              <span>
                {inbox.count === undefined
                  ? "Tu bandeja"
                  : `${inbox.count} avisos · ${inbox.unreadCount ?? 0} sin leer`}
              </span>
              <button
                type="button"
                className="secondary"
                disabled={!inbox.unreadCount || inbox.writing}
                onClick={() => void inbox.readAll()}
              >
                Marcar todas como leídas
              </button>
            </div>
            <div className="notifications-feedback" aria-live="polite">
              {inbox.busy && <p role="status">Cargando notificaciones…</p>}
              {inbox.error && (
                <div role="alert">
                  <p>{inbox.error}</p>
                  <button
                    disabled={inbox.writing || inbox.busy}
                    onClick={() => void inbox.refresh(true).catch(() => {})}
                  >
                    Reintentar notificaciones
                  </button>
                </div>
              )}
            </div>
            <NotificationPreferencesForm />
            {grouped && groups.error && (
              <div role="alert">
                <p>{groups.error}</p>
                <button
                  className="secondary"
                  disabled={groups.busy}
                  onClick={groups.refresh}
                >
                  Reintentar grupos
                </button>
              </div>
            )}
            {grouped && groups.busy && (
              <p role="status">Cargando grupos de avisos…</p>
            )}
            {!inbox.busy &&
              !inbox.error &&
              !(grouped && (groups.busy || groups.error)) &&
              (grouped
                ? groups.count === 0
                : tab === "pending"
                  ? inbox.unreadCount === 0
                  : inbox.count === 0) && (
                <div className="notifications-empty">
                  <UiIcon name="bell" />
                  <strong>
                    {tab === "pending"
                      ? "No tienes notificaciones pendientes"
                      : "No tienes notificaciones"}
                  </strong>
                  <p>Los cambios de tu perfil aparecerán aquí.</p>
                </div>
              )}
            {!grouped &&
              !inbox.busy &&
              !inbox.error &&
              tab === "pending" &&
              !!inbox.unreadCount &&
              !items.length && (
                <p className="notifications-page-hint">
                  No hay pendientes entre los avisos cargados.{" "}
                  {inbox.hasMore
                    ? "Carga más avisos para continuar."
                    : "Vuelve a recientes para revisar el inicio de la bandeja."}
                </p>
              )}
            <div
              role="tabpanel"
              id={`${id}-history`}
              aria-labelledby={`${id}-${tab}`}
              tabIndex={0}
            >
              <ul
                className="notifications-history"
                aria-busy={inbox.busy || inbox.writing}
              >
                {grouped
                  ? groups.items.map((group) => (
                      <li key={group.id} data-read={group.unread_count === 0}>
                        <strong>{group.title}</strong>
                        <NotificationPurpose target={group.target_url} />
                        <p>
                          {group.count} avisos · {group.unread_count} sin leer
                        </p>
                        {group.master_context && (
                          <p className="notification-master-context">
                            <UiIcon name="layers" />
                            <span>
                              {group.master_context.master_name} · Periodo{" "}
                              {group.master_context.period}
                            </span>
                          </p>
                        )}
                        <time dateTime={group.last_created_at}>
                          {notificationTime(group.last_created_at)}
                        </time>
                        {notificationTarget(group.target_url, canViewUsers) && (
                          <div className="notification-actions">
                            <Link
                              to={notificationTarget(
                                group.target_url,
                                canViewUsers,
                              )!}
                              onClick={close}
                            >
                              <UiIcon name="eye" />
                              {group.target_url === "/users?tab=access-requests"
                                ? "Ver solicitudes"
                                : group.target_url === "/users"
                                  ? "Ver Usuarios"
                                  : group.kind === "master.published"
                                    ? "Ver versión"
                                    : "Ver perfil"}
                            </Link>
                          </div>
                        )}
                      </li>
                    ))
                  : notificationGroups(items).flatMap((group) => [
                      <li
                        key={`group-${group.label}`}
                        role="presentation"
                        className="notification-date-heading"
                      >
                        <h3>{group.label}</h3>
                      </li>,
                      ...group.items.map((item) => (
                        <li key={item.id} data-read={!!item.read_at}>
                          <strong>{item.title}</strong>
                          <NotificationPurpose target={item.target_url} />
                          <p>{item.message}</p>
                          {item.master_context && (
                            <p className="notification-master-context">
                              <UiIcon name="layers" />
                              <span>
                                {item.master_context.master_name} · Periodo{" "}
                                {item.master_context.period}
                              </span>
                            </p>
                          )}
                          <time dateTime={item.created_at}>
                            {notificationTime(item.created_at)}
                          </time>
                          <span className="notification-read-status">
                            {item.read_at ? "Leída" : "Sin leer"}
                          </span>
                          <div className="notification-actions">
                            {notificationTarget(
                              item.target_url,
                              canViewUsers,
                            ) && (
                              <Link
                                to={notificationTarget(
                                  item.target_url,
                                  canViewUsers,
                                )!}
                                onClick={close}
                              >
                                <UiIcon name="eye" />
                                {item.target_url ===
                                "/users?tab=access-requests"
                                  ? "Ver solicitudes"
                                  : item.target_url === "/users"
                                    ? "Ver Usuarios"
                                    : item.kind === "master.published"
                                      ? "Ver versión"
                                      : "Ver perfil"}
                              </Link>
                            )}
                            {!item.read_at && (
                              <button
                                className="secondary"
                                disabled={inbox.writing}
                                onClick={() => void inbox.readOne(item.id)}
                              >
                                Marcar como leída
                              </button>
                            )}
                          </div>
                        </li>
                      )),
                    ])}
              </ul>
            </div>
            {(grouped ? groups.hasMore : inbox.hasMore) && (
              <button
                className="notifications-more secondary"
                disabled={inbox.busy || inbox.writing || groups.busy}
                onClick={() =>
                  grouped
                    ? groups.loadMore()
                    : void inbox.loadMore().catch(() => {})
                }
              >
                Cargar más notificaciones
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
