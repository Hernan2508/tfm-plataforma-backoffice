import { NavLink } from "react-router";
import { UiIcon, type IconName } from "../../shared/ui/UiIcon";
import { useWorkspaceNavigation } from "./WorkspaceNavigation";
export function NavigationLinks({
  items,
  onNavigate,
  favorites = true,
}: {
  items: { path: string; label: string; icon: IconName; detail?: string }[];
  onNavigate: () => void;
  favorites?: boolean;
}) {
  const navigation = useWorkspaceNavigation();
  return (
    <div className="navigation-links">
      {items.map((item) => (
        <div className="navigation-link-row" key={item.path}>
          <NavLink
            to={item.path}
            end={item.path === "/"}
            title={item.label}
            onClick={onNavigate}
          >
            <span className="nav-icon">
              <UiIcon name={item.icon} />
            </span>
            <span className="nav-label">
              {item.label}
              {item.detail === "Próximamente" && <small>Próximamente</small>}
            </span>
          </NavLink>
          {favorites && (
            <button
              type="button"
              className="navigation-favorite secondary"
              aria-label={`${navigation.options.favorites.includes(item.path) ? "Quitar de favoritos" : "Agregar a favoritos"}: ${item.label}`}
              aria-pressed={navigation.options.favorites.includes(item.path)}
              onClick={() => navigation.toggleFavorite(item.path)}
              title="Favorito"
            >
              <UiIcon name="star" />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
