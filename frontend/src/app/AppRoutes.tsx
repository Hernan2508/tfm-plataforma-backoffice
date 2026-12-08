import { lazy, Suspense } from "react";
import { useRoutes } from "react-router";
import { authRoutes } from "./routes/auth/routes";
import { privateRoutes } from "./routes/workspace/routes";
import { RouteLoadingBoundary } from "./routes/RouteLoadingBoundary";

const DocsPage = lazy(() => import("../features/docs/DocsPage"));
export function AppRoutes() {
  const routes = useRoutes([
    {
      path: "/docs",
      element: (
        <Suspense fallback={<p role="status">Preparando documentación…</p>}>
          <DocsPage />
        </Suspense>
      ),
    },
    ...authRoutes,
    ...privateRoutes,
  ]);
  return <RouteLoadingBoundary>{routes}</RouteLoadingBoundary>;
}
