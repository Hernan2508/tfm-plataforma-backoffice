import { lazy } from "react";
import { Link, Navigate, Outlet, type RouteObject } from "react-router";
import {
  useSession,
  useAuthenticatedSession,
} from "../../../features/auth/SessionProvider";
import { PageHeading } from "../../../shared/ui/feedback";
import { workspaceSections } from "../../navigation";
import { configurationRoutes } from "./configuration/routes";
import { masterRoutes } from "./masters/routes";
import { AreaRoute } from "./AreaRoute";
import { useWorkspaceNavigation } from "../../layout/WorkspaceNavigation";
import { useWorkSummaryState } from "../../../features/workspace/public";
import { useEffect } from "react";

const HomePage = lazy(() =>
  import("../../../features/home/HomePage").then((module) => ({
    default: module.HomePage,
  })),
);
const PretemporalPage = lazy(
  () => import("../../../features/workloads/PretemporalPage"),
);
const WorkloadsPage = lazy(
  () => import("../../../features/workloads/WorkloadsPage"),
);

function RequireSession() {
  return useSession().me ? <Outlet /> : <Navigate to="/login" replace />;
}
function HomeRoute() {
  const { me } = useAuthenticatedSession();
  const navigation = useWorkspaceNavigation();
  const summary = useWorkSummaryState();
  const refreshSummary = summary.refresh;
  useEffect(() => {
    refreshSummary();
  }, [refreshSummary]);
  return (
    <HomePage
      me={me}
      sections={workspaceSections(me)}
      summary={summary}
      cardPreferences={{
        order: navigation.options.homeOrder,
        hidden: navigation.options.homeHidden,
        onChange: (next) =>
          navigation.change({ homeOrder: next.order, homeHidden: next.hidden }),
      }}
      favorites={navigation.options.favorites.flatMap(
        (path) =>
          navigation.destinations.find((item) => item.path === path) ?? [],
      )}
      recent={navigation.options.recent.flatMap(
        (path) =>
          navigation.destinations.find((item) => item.path === path) ?? [],
      )}
    />
  );
}
function NotFound() {
  return (
    <>
      <PageHeading
        title="Página no encontrada"
        detail="Selecciona una opción del menú."
      />
      <Link to="/profile">Ir a mi perfil</Link>
    </>
  );
}
export const privateRoutes: RouteObject[] = [
  {
    element: <RequireSession />,
    children: [
      { path: "/", element: <HomeRoute /> },
      ...configurationRoutes,
      ...masterRoutes,
      { path: "/workloads/pretemporal", element: <PretemporalPage /> },
      { path: "/workloads/reports", element: <WorkloadsPage /> },
      { path: "/etl", element: <AreaRoute section="etl" /> },
      { path: "/reports", element: <AreaRoute section="reports" /> },
      { path: "*", element: <NotFound /> },
    ],
  },
];
