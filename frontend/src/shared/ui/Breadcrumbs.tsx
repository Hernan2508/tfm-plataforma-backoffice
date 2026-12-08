import { Link } from "react-router";
import { UiIcon } from "./UiIcon";
import "./Breadcrumbs.css";
export function Breadcrumbs({
  items,
  label = "Ruta de navegación",
}: {
  items: { label: string; path?: string }[];
  label?: string;
}) {
  return (
    <nav className="breadcrumbs" aria-label={label}>
      <ol>
        {items.map((item, index) => (
          <li key={`${index}:${item.label}`}>
            {index > 0 && (
              <span className="breadcrumb-separator" aria-hidden="true">
                <UiIcon name="chevron" />
              </span>
            )}
            {item.path && index < items.length - 1 ? (
              <Link to={item.path}>
                {index === 0 && <UiIcon name="home" />}
                {item.label}
              </Link>
            ) : (
              <span aria-current="page">{item.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
