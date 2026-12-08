import { authApi } from "./api";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation, useNavigate } from "react-router";
import { api, ApiError, errorOf } from "../../shared/api/accessClient";
import { activityGate } from "./sessionActivity";
import { captureLinkToken, clearLinkToken } from "./linkToken";
import type { Me } from "../../shared/api/accessClient";

export const PUBLIC_PATHS = [
  "/login",
  "/password-reset",
  "/password-reset/confirm",
  "/invitations/accept",
  "/create-access",
  "/access-requests/confirm",
  "/docs",
];
const LINK_PATHS = [
  "/password-reset/confirm",
  "/invitations/accept",
  "/access-requests/confirm",
];

captureLinkToken();

function useSessionController() {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [sessionKey, setSessionKey] = useState(0);
  const knownSession = useRef(false);
  const { pathname } = useLocation();
  const previousPath = useRef(pathname);
  const routerNavigate = useNavigate();
  const navigateRef = useRef(routerNavigate);

  useEffect(() => {
    navigateRef.current = routerNavigate;
  }, [routerNavigate]);

  const navigate = useCallback((path: string, replace = false) => {
    if (LINK_PATHS.includes(location.pathname) && path !== location.pathname)
      clearLinkToken();
    void navigateRef.current(path, { replace });
    window.scrollTo(0, 0);
  }, []);

  const identityId = useRef<string | undefined>(undefined);
  const clearSession = useCallback(
    (message = "", redirect = true) => {
      api.clear();
      clearLinkToken();
      setMe(null);
      setSessionKey((k) => k + 1);
      knownSession.current = false;
      identityId.current = undefined;
      setNotice(message);
      if (redirect) navigate("/login", true);
    },
    [navigate],
  );

  const adoptIdentity = useCallback(
    (current: Me, force = false, transportChanged = false) => {
      if (
        force ||
        (identityId.current && identityId.current !== current.user.id)
      ) {
        if (!transportChanged) api.clear();
        setSessionKey((k) => k + 1);
      }
      identityId.current = current.user.id;
      knownSession.current = true;
      setMe(current);
    },
    [],
  );
  const refresh = useCallback(async () => {
    const generation = api.sessionGeneration();
    const current = await authApi.me();
    if (generation === api.sessionGeneration()) adoptIdentity(current);
  }, [adoptIdentity]);
  const acceptDocsLogin = useCallback(async () => {
    api.clear();
    setMe(null);
    setSessionKey((k) => k + 1);
    setNotice("");
    try {
      await api.renewCsrf();
      await refresh();
    } catch (error) {
      setNotice(errorOf(error));
    }
  }, [refresh]);

  const login = useCallback(
    async (body: Parameters<typeof authApi.login>[0]) => {
      adoptIdentity(await authApi.login(body), true, true);
      setNotice("");
      navigate("/", true);
    },
    [navigate, adoptIdentity],
  );

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
      clearSession("Has cerrado tu sesión.");
    } catch (error) {
      setNotice(errorOf(error));
    }
  }, [clearSession]);

  useEffect(() => {
    let live = true;
    const generation = api.sessionGeneration();
    api.onSessionLost = (code) => {
      if (location.pathname === "/docs") {
        clearSession(
          knownSession.current || code === "session_expired"
            ? "Tu sesión terminó. Puedes consultar el contrato; para probar operaciones protegidas, inicia sesión de nuevo."
            : "",
          false,
        );
        return;
      }
      if (PUBLIC_PATHS.includes(location.pathname)) {
        setMe(null);
        return;
      }
      clearSession(
        knownSession.current || code === "session_expired"
          ? "Tu sesión terminó. Inicia sesión de nuevo."
          : "",
      );
    };
    if (LINK_PATHS.includes(location.pathname)) setLoading(false);
    else
      void authApi
        .me()
        .then((current) => {
          if (!live || generation !== api.sessionGeneration()) return;
          adoptIdentity(current);
          if (location.pathname === "/login") navigate("/", true);
        })
        .catch((error) => {
          if (
            live &&
            !(
              error instanceof ApiError &&
              ["not_authenticated", "session_expired"].includes(error.code)
            )
          )
            setNotice(errorOf(error));
        })
        .finally(() => {
          if (live) setLoading(false);
        });
    return () => {
      live = false;
      api.onSessionLost = () => {};
      clearLinkToken();
      api.clear();
    };
  }, [clearSession, navigate, adoptIdentity]);

  useEffect(() => {
    if (
      LINK_PATHS.includes(previousPath.current) &&
      previousPath.current !== pathname
    )
      clearLinkToken(previousPath.current);
    previousPath.current = pathname;
  }, [pathname]);

  const authenticated = !!me;

  useEffect(() => {
    if (!authenticated) return;
    let live = true;
    const interact = activityGate(async () => {
      const generation = api.sessionGeneration();
      await authApi.activity();
      const current = await authApi.me();
      if (live && generation === api.sessionGeneration())
        adoptIdentity(current);
    });
    const handle = (event: Event) => interact(event.isTrusted);
    const visible = () => {
      if (document.visibilityState === "visible")
        void refresh().catch(() => {});
    };
    document.addEventListener("pointerdown", handle);
    document.addEventListener("keydown", handle);
    document.addEventListener("visibilitychange", visible);
    return () => {
      live = false;
      document.removeEventListener("pointerdown", handle);
      document.removeEventListener("keydown", handle);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [authenticated, refresh, adoptIdentity]);

  useEffect(() => {
    if (!me) return;
    const deadline = Math.min(
      Date.parse(me.session.idle_expires_at),
      Date.parse(me.session.absolute_expires_at),
    );
    const timer = window.setTimeout(
      () => {
        void refresh().catch((error) => {
          if (!(
            error instanceof ApiError &&
            ["not_authenticated", "session_expired"].includes(error.code)
          ))
            clearSession(
              "No pudimos comprobar tu sesión. Inicia sesión de nuevo.",
            );
        });
      },
      Math.max(1000, deadline - Date.now() + 200),
    );
    return () => window.clearTimeout(timer);
  }, [me, refresh, clearSession]);

  return {
    me,
    loading,
    notice,
    sessionKey,
    navigate,
    clearSession,
    refresh,
    acceptDocsLogin,
    login,
    logout,
    dismissNotice: () => setNotice(""),
  };
}
type SessionState = ReturnType<typeof useSessionController>;
const SessionContext = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const session = useSessionController();

  return (
    <SessionContext.Provider value={session}>
      {children}
    </SessionContext.Provider>
  );
}

export function useSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error("SessionProvider requerido");

  return session;
}

export function useAuthenticatedSession() {
  const session = useSession();
  if (!session.me) throw new Error("Se requiere sesión válida");

  return { ...session, me: session.me };
}
