import { NavigationTooltip } from "./NavigationTooltip";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { NavLink, useLocation } from "react-router";
import type { Me } from "../../shared/api/accessClient";
import { UiIcon } from "../../shared/ui/UiIcon";
import { Tooltip } from "../../shared/ui/Tooltip";
import { useWorkspaceNavigation } from "./WorkspaceNavigation";
import { NavigationLinks } from "./NavigationLinks";
import { SidebarFlyout } from "./SidebarFlyout";
export function Sidebar({
  collapsed,
  toggleCollapsed,
  dismissNotice,
  navigationRef,
  mobileHidden = false,
}: {
  me: Me;
  collapsed: boolean;
  toggleCollapsed: () => void;
  dismissNotice: () => void;
  navigationRef: RefObject<HTMLElement | null>;
  mobileHidden?: boolean;
}) {
  const model = useWorkspaceNavigation();
  const { sections, active, options, catalog, change } = model;
  const [flyout, setFlyout] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();
  const close = useCallback((restore = false) => {
    setFlyout(undefined);
    if (restore) trigger.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    setFlyout(undefined);
  }, [pathname, collapsed]);
  const selected = sections.find((section) => section.id === flyout);
  const favorites = model.destinations.filter((item) =>
    options.favorites.includes(item.path),
  );
  function go() {
    close();
    dismissNotice();
  }
  function status(sectionId: string) {
    return sectionId === "masters" ? (
      <>
        {catalog.projection.busy && (
          <p role="status" className="navigation-loading">
            Cargando maestras…
          </p>
        )}
        {catalog.projection.error && (
          <>
            <p role="alert">No se pudieron cargar las maestras.</p>
            <button className="secondary" onClick={catalog.reload}>
              Reintentar maestras
            </button>
          </>
        )}
        {!catalog.projection.busy &&
          !catalog.projection.error &&
          !sections.find((section) => section.id === sectionId)?.links
            .length && <p>No hay maestras autorizadas.</p>}
      </>
    ) : null;
  }
  return (
    <aside className="workspace-sidebar" inert={mobileHidden}>
      <p className="sidebar-heading">ESPACIO DE TRABAJO</p>
      <nav
        id="main-navigation"
        aria-label="Principal"
        ref={navigationRef}
        tabIndex={-1}
      >
        <NavLink to="/" end onClick={go} title="Inicio" aria-label="Inicio">
          <span className="nav-icon">
            <UiIcon name="home" />
          </span>
          <span className="nav-label">Inicio</span>
        </NavLink>
        {!!favorites.length && (
          <div className="sidebar-favorites">
            <p className="sidebar-heading">
              <UiIcon name="star" />
              <span>Favoritos</span>
            </p>
            {collapsed ? (
              <button
                className="sidebar-section-trigger"
                title="Favoritos"
                aria-label="Favoritos"
                aria-expanded={flyout === "favorites"}
                aria-controls={
                  flyout === "favorites" ? "nav-flyout" : undefined
                }
                onClick={(event) => {
                  trigger.current = event.currentTarget;
                  setFlyout(flyout === "favorites" ? undefined : "favorites");
                }}
              >
                <UiIcon name="star" />
                <span className="nav-label">Favoritos</span>
              </button>
            ) : (
              <NavigationLinks
                items={favorites}
                onNavigate={go}
                favorites={false}
              />
            )}
          </div>
        )}
        {sections.map((section) => {
          const expanded = collapsed
            ? flyout === section.id
            : options.expanded.includes(section.id);
          return (
            <div className="sidebar-section" key={section.id}>
              <NavigationTooltip
                enabled={collapsed && flyout !== section.id}
                text={section.label}
              >
                <button
                  className={`sidebar-section-trigger ${active === section.id ? "is-current" : ""}`}
                  aria-label={section.label}
                  aria-expanded={expanded}
                  aria-controls={
                    collapsed
                      ? expanded
                        ? "nav-flyout"
                        : undefined
                      : `nav-${section.id}`
                  }
                  aria-haspopup={collapsed ? "dialog" : undefined}
                  title={section.label}
                  onClick={(event) => {
                    if (collapsed) {
                      trigger.current = event.currentTarget;
                      setFlyout(flyout === section.id ? undefined : section.id);
                    } else
                      change({
                        expanded: options.expanded.includes(section.id)
                          ? options.expanded.filter((id) => id !== section.id)
                          : [...options.expanded, section.id],
                      });
                  }}
                >
                  <UiIcon name={section.icon} />
                  <span className="nav-label">{section.label}</span>
                  <UiIcon name="chevron" />
                </button>
              </NavigationTooltip>
              <div
                id={`nav-${section.id}`}
                className={`sidebar-section-panel ${!collapsed && expanded ? "is-open" : ""}`}
                inert={collapsed || !expanded}
                aria-hidden={collapsed || !expanded}
              >
                <div className="sidebar-section-content">
                  <div className="sidebar-section-links">
                    {status(section.id)}
                    <NavigationLinks items={section.links} onNavigate={go} />
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </nav>
      <p className="navigation-preference-status" role="status">
        {model.message}
      </p>
      <div className="sidebar-bottom">
        <Tooltip
          text={collapsed ? "Expandir menú lateral" : "Colapsar menú lateral"}
        >
          <button
            className="secondary collapse-menu"
            onClick={toggleCollapsed}
            aria-label={
              collapsed ? "Expandir barra lateral" : "Colapsar barra lateral"
            }
          >
            <UiIcon
              key={collapsed ? "expand" : "collapse"}
              name={collapsed ? "sidebarExpand" : "sidebarCollapse"}
            />
            {!collapsed && <span>Colapsar</span>}
          </button>
        </Tooltip>
      </div>
      {collapsed && flyout && (selected || flyout === "favorites") && (
        <SidebarFlyout
          id="nav-flyout"
          title={selected?.label ?? "Favoritos"}
          trigger={trigger}
          onClose={close}
        >
          {selected && status(selected.id)}
          <NavigationLinks
            items={selected?.links ?? favorites}
            onNavigate={go}
          />
        </SidebarFlyout>
      )}
    </aside>
  );
}
