import { IdentityAvatar } from "../../shared/ui/IdentityAvatar";
import { UserAreaSummary } from "../../shared/ui/UserAreas";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link, useLocation } from "react-router";
import { useAuthenticatedSession } from "../../features/auth/SessionProvider";
import { UiIcon } from "../../shared/ui/UiIcon";
import { Tooltip } from "../../shared/ui/Tooltip";
import { useDismissibleLayer } from "../../shared/ui/useDismissibleLayer";
import { InterfacePreferences } from "./InterfacePreferences";
import { useOptionalWorkspaceNavigation } from "./WorkspaceNavigation";
import { configurationSection } from "../../shared/access/configuration";

export function UserMenu({
  work,
}: {
  work?: (close: () => void) => ReactNode;
}) {
  const { me, logout } = useAuthenticatedSession();
  const [open, setOpen] = useState(false);
  const [workOpen, setWorkOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const profile = useRef<HTMLAnchorElement>(null);
  const id = useId();
  const { pathname } = useLocation();
  const navigation = useOptionalWorkspaceNavigation();
  const close = useCallback(() => {
    setOpen(false);
    setWorkOpen(false);
    trigger.current?.focus();
  }, []);
  useDismissibleLayer(open, container, profile, close);
  useEffect(() => {
    setOpen(false);
    setWorkOpen(false);
  }, [pathname]);
  useEffect(() => {
    if (open && !configurationSection(me, "profile"))
      container.current
        ?.querySelector<HTMLElement>(
          ".user-menu-panel a, .user-menu-panel summary, .user-menu-panel button",
        )
        ?.focus();
  }, [open, me]);
  return (
    <div className="user-menu" ref={container}>
      <Tooltip text="Mi cuenta y preferencias">
        <button
          className="user-menu-trigger"
          ref={trigger}
          aria-label={`Menú de ${me.user.display_name}`}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-controls={open ? id : undefined}
          onClick={() => {
            if (open) setWorkOpen(false);
            setOpen((value) => !value);
          }}
        >
          <IdentityAvatar
            userId={me.user.id}
            name={me.user.display_name}
            photoUrl={me.user.photo_url}
            updatedAt={me.user.photo_updated_at}
          />
          <span className="user-menu-name">{me.user.display_name}</span>
          <UiIcon name="chevron" />
        </button>
      </Tooltip>
      {open && (
        <section
          id={id}
          className="user-menu-panel"
          role="dialog"
          aria-label="Mi cuenta"
          onKeyDown={(event) => {
            if (event.key !== "Tab") return;
            const nodes = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>(
                "a[href],button:not(:disabled),select,summary",
              ),
            ).filter(
              (node) =>
                !node.closest("details:not([open])") ||
                node.tagName === "SUMMARY",
            );
            if (event.shiftKey && document.activeElement === nodes[0]) {
              event.preventDefault();
              nodes.at(-1)?.focus();
            } else if (
              !event.shiftKey &&
              document.activeElement === nodes.at(-1)
            ) {
              event.preventDefault();
              nodes[0]?.focus();
            }
          }}
        >
          <div className="user-menu-identity">
            <strong>{me.user.display_name}</strong>
            <small>{me.user.email}</small>
            <UserAreaSummary user={me.user} />
          </div>
          {configurationSection(me, "profile") && (
            <Link to="/profile" ref={profile} onClick={close}>
              <UiIcon name="user" />
              Mi perfil
            </Link>
          )}
          {configurationSection(me, "security") && (
            <Link to="/security" onClick={close}>
              <UiIcon name="lock" />
              Seguridad
            </Link>
          )}
          {configurationSection(me, "own_permissions") && (
            <Link to="/permissions" onClick={close}>
              <UiIcon name="shield" />
              Mis permisos
            </Link>
          )}
          {work && (
            <details
              className="user-work"
              open={workOpen}
              onToggle={(event) => setWorkOpen(event.currentTarget.open)}
            >
              <summary>
                <UiIcon name="file" />
                Mi trabajo
              </summary>
              {workOpen && (
                <>
                  <Link to="/operations" onClick={close}>
                    <UiIcon name="clock" />
                    Mis operaciones
                  </Link>
                  {work(close)}
                </>
              )}
            </details>
          )}
          {navigation && <InterfacePreferences />}
          <button onClick={() => void logout()}>
            <UiIcon name="logout" />
            Cerrar sesión
          </button>
        </section>
      )}
    </div>
  );
}
