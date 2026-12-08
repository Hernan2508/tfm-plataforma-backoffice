import { Link } from "react-router";
import { UiIcon, type IconName } from "../../shared/ui/UiIcon";
export type HomeAccess = { path: string; label: string; icon: IconName };
export function HomeAccessLinks({
  favorites,
  recent,
}: {
  favorites: HomeAccess[];
  recent: HomeAccess[];
}) {
  if (!favorites.length && !recent.length) return null;
  return (
    <div className="home-personal-access">
      {(
        [
          ["Favoritos", favorites],
          ["Accesos recientes", recent],
        ] as const
      )
        .filter(([, items]) => items.length)
        .map(([label, items]) => (
          <section key={label} aria-label={label}>
            <ul>
              {items.map((item) => (
                <li key={item.path}>
                  <Link to={item.path}>
                    <UiIcon name={item.icon} />
                    <span>{item.label}</span>
                    <UiIcon name="arrow" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
    </div>
  );
}
