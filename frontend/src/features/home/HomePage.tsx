import type { HomeModulePreferences } from "./HomeModules";

import type { Me } from "../../shared/api/accessClient";
import type { WorkspaceSection, WorkSummaryState } from "../workspace/public";
import { UiIcon } from "../../shared/ui/UiIcon";
import "./home.css";
import { HomeSummary } from "./HomeSummary";
import { WorkAttention } from "../workspace/public";
import type { HomeAccess } from "./HomeAccessLinks";
import { HomeWelcome } from "./HomeWelcome";
import { HomeNavigation } from "./HomeNavigation";
import { useHomeRefresh } from "./useHomeRefresh";
import "./HomeDashboard.css";

export function HomePage({
  me,
  sections,
  summary,
  cardPreferences,
  favorites = [],
  recent = [],
}: {
  me: Me;
  sections: WorkspaceSection[];
  summary?: WorkSummaryState;
  cardPreferences?: HomeModulePreferences;
  favorites?: HomeAccess[];
  recent?: HomeAccess[];
}) {
  const refreshRevision = useHomeRefresh(summary?.refresh);
  return (
    <section className="home-page">
      <div className="page-heading">
        <p className="eyebrow">TU ESPACIO DE TRABAJO</p>
        <h1 tabIndex={-1}>Inicio</h1>
      </div>
      <HomeWelcome
        name={me.user.display_name}
        summary={summary}
        catalogPath={
          sections.find(
            (section) => section.id === "masters" && section.allowed,
          )?.path
        }
      />
      {summary && (
        <HomeSummary
          state={summary}
          attention={
            <WorkAttention me={me} refreshRevision={refreshRevision} />
          }
        />
      )}
      <HomeNavigation
        sections={sections}
        preferences={cardPreferences}
        favorites={favorites}
        recent={recent}
      />
      <div className="home-account">
        <UiIcon name="shield" />
        <div>
          <strong>Tu acceso es personal</strong>
          <p>
            Las opciones disponibles pueden cambiar cuando se actualizan tus
            permisos. Consulta tu cuenta desde el menú de usuario.
          </p>
        </div>
      </div>
    </section>
  );
}
