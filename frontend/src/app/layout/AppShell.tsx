import "./AppShell.css";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { PUBLIC_PATHS, useSession } from "../../features/auth/SessionProvider";
import { Sidebar } from "./Sidebar";
import { UserMenu } from "./UserMenu";
import { ThemeButton } from "../../shared/theme/ThemeProvider";
import { Notice } from "../../shared/ui/feedback";
import { Brand } from "../../shared/ui/Brand";
import { UiIcon } from "../../shared/ui/UiIcon";
import { NotificationBell } from "../../features/notifications/NotificationBell";
import { useOptionalWorkspaceNavigation } from "./WorkspaceNavigation";
import { QuickNavigation } from "./QuickNavigation";
import { WorkspaceHelp } from "./WorkspaceHelp";
import { WorkspaceBreadcrumbs } from "./WorkspaceBreadcrumbs";
import { MyWorkSummary } from "../../features/workspace/public";
import "./workspaceEnhancements.css";
import "./workspaceMotion.css";
import "./mobilePresentation.css";
import { SessionExpiryNotice } from "../../features/auth/public";

export function AppShell({
  children,
  notice,
}: {
  children: ReactNode;
  notice: string;
}) {
  const { me, dismissNotice } = useSession();
  const { pathname } = useLocation();
  const navigationModel = useOptionalWorkspaceNavigation();
  const collapsed = navigationModel?.options.collapsed ?? false;
  const [mobileOpen, setMobileOpen] = useState(false);
  const [mobile, setMobile] = useState(
    () => window.matchMedia?.("(max-width: 800px)").matches ?? false,
  );
  const rail = collapsed && !mobile;
  const menuButton = useRef<HTMLButtonElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const accessPage = PUBLIC_PATHS.includes(pathname) && pathname !== "/docs";
  const workspace = !!me && pathname !== "/docs";

  useEffect(() => {
    const media = window.matchMedia?.("(max-width: 800px)");
    if (!media) return;
    const update = () => {
      setMobile(media.matches);
      if (!media.matches) setMobileOpen(false);
    };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);
  useEffect(() => {
    if (!mobileOpen) return;
    navigation.current?.querySelector<HTMLElement>("a")?.focus();
    const close = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        setMobileOpen(false);
        menuButton.current?.focus();
      }
      if (event.key === "Tab") {
        const nodes = Array.from(
          navigation.current?.querySelectorAll<HTMLElement>(
            "a[href],button:not(:disabled)",
          ) ?? [],
        ).filter((node) => !node.closest('[inert],[aria-hidden="true"]'));
        if (event.shiftKey && document.activeElement === nodes[0]) {
          event.preventDefault();
          menuButton.current?.focus();
        } else if (!event.shiftKey && document.activeElement === nodes.at(-1)) {
          event.preventDefault();
          menuButton.current?.focus();
        } else if (document.activeElement === menuButton.current) {
          event.preventDefault();
          (event.shiftKey ? nodes.at(-1) : nodes[0])?.focus();
        }
      }
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [mobileOpen]);

  if (accessPage)
    return (
      <>
        <a href="#content" className="skip">
          Saltar al contenido
        </a>
        <main id="content" className="access-main">
          {children}
        </main>
      </>
    );

  return (
    <div
      className="app-shell"
      data-interface-density={navigationModel?.options.density}
      data-interface-text={navigationModel?.options.text}
      data-interface-motion={navigationModel?.options.motion}
    >
      <a href="#content" className="skip">
        Saltar al contenido
      </a>
      <header className="topbar">
        {workspace && (
          <button
            className="shell-icon-button mobile-menu"
            ref={menuButton}
            aria-controls="main-navigation"
            aria-expanded={mobileOpen}
            aria-label={mobileOpen ? "Cerrar menú" : "Abrir menú"}
            onClick={() => setMobileOpen((v) => !v)}
          >
            <UiIcon
              key={String(mobileOpen)}
              name={mobileOpen ? "close" : "menu"}
            />
          </button>
        )}
        <Link className="brand" to={me ? "/" : "/login"}>
          <Brand />
        </Link>
        <div className="topbar-actions" inert={mobileOpen}>
          {navigationModel && (
            <>
              <QuickNavigation />
              <WorkspaceHelp />
            </>
          )}
          <ThemeButton workspace />
          {me && (
            <>
              <NotificationBell
                canViewUsers={
                  me.configuration?.sections.includes("users") === true
                }
              />
              <UserMenu
                work={(close) => <MyWorkSummary onNavigate={close} />}
              />
            </>
          )}
        </div>
      </header>
      <div
        className={
          workspace
            ? `workspace ${rail ? "is-collapsed" : ""} ${mobileOpen ? "is-mobile-open" : ""}`
            : "docs-layout"
        }
      >
        {workspace && me && (
          <Sidebar
            me={me}
            collapsed={rail}
            mobileHidden={mobile && !mobileOpen}
            toggleCollapsed={() =>
              navigationModel?.change({ collapsed: !collapsed })
            }
            dismissNotice={() => {
              dismissNotice();
              setMobileOpen(false);
            }}
            navigationRef={navigation}
          />
        )}
        {workspace && mobileOpen && (
          <button
            className="sidebar-backdrop"
            aria-label="Cerrar menú lateral"
            onClick={() => {
              setMobileOpen(false);
              menuButton.current?.focus();
            }}
          />
        )}
        <main id="content" inert={workspace && mobileOpen}>
          <Notice message={notice} />
          {workspace && me && <SessionExpiryNotice session={me.session} />}
          {workspace && navigationModel && <WorkspaceBreadcrumbs />}
          {children}
        </main>
      </div>
    </div>
  );
}
