import { Link } from "react-router";
import type { WorkspaceSection } from "../workspace/public";
import { UiIcon } from "../../shared/ui/UiIcon";
export type HomeModulePreferences = {
  order: string[];
  hidden: string[];
  onChange: (next: { order: string[]; hidden: string[] }) => void;
};
export function HomeModules({
  sections,
  preferences,
  embedded = false,
}: {
  sections: WorkspaceSection[];
  preferences?: HomeModulePreferences;
  embedded?: boolean;
}) {
  const allowed = sections.filter((section) => section.allowed);
  const order = [
    ...(preferences?.order ?? []).filter((id) =>
      allowed.some((section) => section.id === id),
    ),
    ...allowed
      .map((section) => section.id)
      .filter((id) => !preferences?.order.includes(id)),
  ];
  const ordered = [
    ...order.flatMap(
      (id) => sections.find((section) => section.id === id) ?? [],
    ),
    ...sections.filter((section) => !section.allowed),
  ];
  const move = (index: number, direction: number) => {
    const next = [...order];
    [next[index], next[index + direction]] = [
      next[index + direction],
      next[index],
    ];
    preferences?.onChange({ order: next, hidden: preferences.hidden });
  };
  return (
    <>
      {!embedded && (
        <div className="home-section-heading">
          <h2>Módulos de trabajo</h2>
          <p>Disponibilidad según tus permisos y el estado de cada módulo.</p>
        </div>
      )}
      {preferences && (
        <details className="home-personalization">
          <summary>
            <UiIcon name="settings" />
            Personalizar tarjetas de Inicio
          </summary>
          <p>
            Orden y visibilidad se guardan para tu cuenta en este navegador. Los
            módulos siguen disponibles en el menú lateral.
          </p>
          <ul>
            {order.map((id, index) => {
              const section = sections.find((item) => item.id === id)!;
              return (
                <li key={id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={!preferences.hidden.includes(id)}
                      onChange={(event) =>
                        preferences.onChange({
                          order,
                          hidden: event.target.checked
                            ? preferences.hidden.filter((item) => item !== id)
                            : [...preferences.hidden, id],
                        })
                      }
                    />
                    Mostrar {section.label}
                  </label>
                  <button
                    className="secondary"
                    aria-label={`Mover ${section.label} arriba`}
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                  >
                    Subir
                  </button>
                  <button
                    className="secondary"
                    aria-label={`Mover ${section.label} abajo`}
                    disabled={index === order.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    Bajar
                  </button>
                </li>
              );
            })}
          </ul>
          <button
            className="secondary"
            onClick={() =>
              preferences.onChange({
                order: allowed.map((item) => item.id),
                hidden: [],
              })
            }
          >
            Restablecer Inicio
          </button>
        </details>
      )}
      <div className="home-links">
        {ordered
          .filter(
            (section) =>
              !section.allowed || !preferences?.hidden.includes(section.id),
          )
          .map((section) => {
            const content = (
              <>
                <span className="home-link-icon">
                  <UiIcon name={section.icon} />
                </span>
                <span>
                  <strong>{section.label}</strong>
                  <small>{section.detail}</small>
                  <span className="badge">{section.status}</span>
                </span>
                {section.allowed && <UiIcon name="arrow" />}
              </>
            );
            return section.allowed ? (
              <Link className="home-link" to={section.path} key={section.id}>
                {content}
              </Link>
            ) : (
              <article className="home-link unavailable" key={section.id}>
                {content}
              </article>
            );
          })}
      </div>
      {preferences &&
        allowed.every((section) => preferences.hidden.includes(section.id)) && (
          <p>
            Has ocultado las tarjetas de módulos.{" "}
            <button
              className="secondary"
              onClick={() =>
                preferences.onChange({
                  order: allowed.map((item) => item.id),
                  hidden: [],
                })
              }
            >
              Mostrar todas las tarjetas
            </button>
          </p>
        )}
    </>
  );
}
