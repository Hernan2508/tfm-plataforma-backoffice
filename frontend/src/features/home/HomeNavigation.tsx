import { useId, useRef, useState } from "react";
import type { WorkspaceSection } from "../workspace/public";
import { HomeModules, type HomeModulePreferences } from "./HomeModules";
import { HomeAccessLinks, type HomeAccess } from "./HomeAccessLinks";
import { UiIcon, type IconName } from "../../shared/ui/UiIcon";

export function HomeNavigation({
  sections,
  preferences,
  favorites,
  recent,
}: {
  sections: WorkspaceSection[];
  preferences?: HomeModulePreferences;
  favorites: HomeAccess[];
  recent: HomeAccess[];
}) {
  const [active, setActive] = useState("modules");
  const id = useId();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const tabs: { id: string; label: string; icon: IconName }[] = [
    { id: "modules", label: "Módulos", icon: "catalog" },
    { id: "favorites", label: "Favoritos", icon: "star" },
    { id: "recent", label: "Recientes", icon: "clock" },
  ];
  return (
    <section
      className="home-navigation home-panel"
      aria-label="Accesos de trabajo"
    >
      <header className="home-panel-heading">
        <div>
          <h2>Accesos de trabajo</h2>
          <p>Tus módulos y páginas habituales, en un solo lugar.</p>
        </div>
      </header>
      <div
        className="home-navigation-tabs"
        role="tablist"
        aria-label="Tipos de acceso"
      >
        {tabs.map((tab, index) => (
          <button
            key={tab.id}
            id={`${id}-${tab.id}`}
            ref={(node) => {
              buttons.current[index] = node;
            }}
            type="button"
            role="tab"
            aria-selected={active === tab.id}
            tabIndex={active === tab.id ? 0 : -1}
            aria-controls={`${id}-panel`}
            onClick={() => setActive(tab.id)}
            onKeyDown={(event) => {
              let next = index;
              if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
              else if (event.key === "ArrowLeft")
                next = (index + tabs.length - 1) % tabs.length;
              else if (event.key === "Home") next = 0;
              else if (event.key === "End") next = tabs.length - 1;
              else return;
              event.preventDefault();
              setActive(tabs[next].id);
              buttons.current[next]?.focus();
            }}
          >
            <UiIcon name={tab.icon} />
            {tab.label}
          </button>
        ))}
      </div>
      <div
        className="home-navigation-content"
        id={`${id}-panel`}
        role="tabpanel"
        aria-labelledby={`${id}-${active}`}
        tabIndex={0}
      >
        {active === "modules" ? (
          <HomeModules sections={sections} preferences={preferences} embedded />
        ) : (
          <HomeAccessLinks
            favorites={active === "favorites" ? favorites : []}
            recent={active === "recent" ? recent : []}
          />
        )}
        {active === "favorites" && !favorites.length && (
          <p className="home-empty">
            Marca una página con la estrella del menú para encontrarla aquí.
          </p>
        )}
        {active === "recent" && !recent.length && (
          <p className="home-empty">
            Aquí aparecerán las páginas que visites en este navegador.
          </p>
        )}
      </div>
    </section>
  );
}
