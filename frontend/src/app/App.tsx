import { useEffect, useRef, useState } from "react";
import { createBrowserRouter, RouterProvider, useLocation } from "react-router";
import { SessionProvider, useSession } from "../features/auth/SessionProvider";
import { AppRoutes } from "./AppRoutes";
import { AppShell } from "./layout/AppShell";
import "../shared/theme/theme.css";
import "../shared/theme/utilities.css";
import { ThemeProvider } from "../shared/theme/ThemeProvider";
import { NotificationsProvider } from "../features/notifications/NotificationsProvider";
import { permissionsKey } from "../shared/access/permissions";
import { api } from "../shared/api/accessClient";
import { useLoadRetentionBoundary } from "../shared/hooks/useLoad";
import { WorkspaceNavigationProvider } from "./layout/WorkspaceNavigation";
import { WorkSummaryProvider } from "../features/workspace/public";
import { configurationKey } from "../shared/access/configuration";

function Application() {
  const { loading, sessionKey, notice, me } = useSession();
  const { pathname } = useLocation();
  const contextKey = JSON.stringify([
    sessionKey,
    api.sessionGeneration(),
    me?.user.id,
    me?.user.scope_id,
    me && permissionsKey(me),
    me && configurationKey(me),
  ]);
  useLoadRetentionBoundary(contextKey);
  const previousPath = useRef(pathname);

  useEffect(() => {
    const preserveDirectory =
      /^\/users(?:\/[^/]+)?$/.test(previousPath.current) &&
      /^\/users(?:\/[^/]+)?$/.test(pathname);
    previousPath.current = pathname;
    if (preserveDirectory) return;
    document.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
    const content = document.getElementById("content");
    if (content) {
      content.scrollTop = 0;
      content.scrollLeft = 0;
    }
  }, [pathname, loading]);

  if (loading)
    return (
      <div className="loading" role="status">
        Preparando acceso…
      </div>
    );

  const shell = (
    <NotificationsProvider active={!!me} contextKey={contextKey}>
      <AppShell notice={notice}>
        <AppRoutes key={sessionKey} />
      </AppShell>
    </NotificationsProvider>
  );
  return me ? (
    <WorkspaceNavigationProvider key={contextKey} me={me}>
      <WorkSummaryProvider context={contextKey}>{shell}</WorkSummaryProvider>
    </WorkspaceNavigationProvider>
  ) : (
    shell
  );
}

export function App() {
  const [router] = useState(() =>
    createBrowserRouter([
      {
        path: "*",
        element: (
          <SessionProvider>
            <Application />
          </SessionProvider>
        ),
      },
    ]),
  );
  useEffect(() => () => router.dispose(), [router]);
  return (
    <ThemeProvider>
      <RouterProvider router={router} />
    </ThemeProvider>
  );
}
