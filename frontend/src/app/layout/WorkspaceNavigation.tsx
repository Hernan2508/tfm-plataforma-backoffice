import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { useLocation } from "react-router";
import { api, type Me } from "../../shared/api/accessClient";
import { permissionsKey } from "../../shared/access/permissions";
import { configurationKey } from "../../shared/access/configuration";
import { workspaceSections, workspaceLinks } from "../navigation";
import { useUsersCatalog } from "../routes/workspace/configuration/useUsersCatalog";
import {
  readInterfaceOptions,
  writeInterfaceOptions,
  type InterfaceOptions,
} from "./workspacePreferences";

function useNavigationModel(me: Me) {
  const catalog = useUsersCatalog(me);
  const sections = workspaceSections(
    me,
    catalog.projection.error ? [] : catalog.projection.masters,
  ).filter((section) => section.allowed);
  const destinations = [
    ...workspaceLinks(me).filter((item) => item.path !== "/masters"),
    ...sections.flatMap((section) => [
      {
        path: section.path,
        label: section.label,
        detail:
          section.status === "Próximamente"
            ? `Próximamente · ${section.detail}`
            : section.detail,
        icon: section.icon,
      },
      ...section.links,
    ]),
  ].filter(
    (item, index, all) =>
      all.findIndex((other) => other.path === item.path) === index,
  );
  const [saved, setSaved] = useState(() => readInterfaceOptions(me.user.id));
  const [message, setMessage] = useState("");
  const allowed = new Set(destinations.map((item) => item.path));
  const options = {
    ...saved,
    favorites: saved.favorites.filter((path) => allowed.has(path)),
    recent: saved.recent.filter((path) => allowed.has(path)),
    expanded: saved.expanded.filter((id) =>
      sections.some((section) => section.id === id),
    ),
    homeOrder: saved.homeOrder.filter((id) =>
      sections.some((section) => section.id === id),
    ),
    homeHidden: saved.homeHidden.filter((id) =>
      sections.some((section) => section.id === id),
    ),
  };
  const { pathname } = useLocation();
  const active = sections.find(
    (section) =>
      section.path === pathname ||
      pathname.startsWith(section.path + "/") ||
      section.links.some(
        (item) =>
          pathname === item.path || pathname.startsWith(item.path + "/"),
      ),
  )?.id;
  function change(patch: Partial<InterfaceOptions>) {
    const next = {
      ...saved,
      ...patch,
      homeOrder: (patch.homeOrder ?? saved.homeOrder).filter((id) =>
        sections.some((section) => section.id === id),
      ),
      homeHidden: (patch.homeHidden ?? saved.homeHidden).filter((id) =>
        sections.some((section) => section.id === id),
      ),
    };
    setSaved(next);
    try {
      writeInterfaceOptions(me.user.id, next);
      setMessage("");
    } catch {
      setMessage(
        "La preferencia se aplica en esta sesión; el navegador no permitió guardarla.",
      );
    }
  }
  const allowedKey = JSON.stringify([...allowed]);
  useEffect(() => {
    if (catalog.projection.busy || catalog.projection.error) return;
    const valid = new Set<string>(JSON.parse(allowedKey));
    setSaved((previous) => {
      const favorites = previous.favorites.filter((path) => valid.has(path));
      const recent = previous.recent.filter((path) => valid.has(path));
      if (
        JSON.stringify([favorites, recent]) ===
        JSON.stringify([previous.favorites, previous.recent])
      )
        return previous;
      const next = { ...previous, favorites, recent };
      try {
        writeInterfaceOptions(me.user.id, next);
      } catch {
        /* Preferences remain scoped in memory. */
      }
      return next;
    });
  }, [
    allowedKey,
    catalog.projection.busy,
    catalog.projection.error,
    me.user.id,
  ]);
  useEffect(() => {
    if (!active) return;
    setSaved((previous) => {
      if (previous.expanded.includes(active)) return previous;
      const next = { ...previous, expanded: [...previous.expanded, active] };
      try {
        writeInterfaceOptions(me.user.id, next);
      } catch {
        /* Keep the current section available. */
      }
      return next;
    });
  }, [active, pathname, me.user.id]);
  const current = destinations
    .filter((item) =>
      item.path === "/"
        ? pathname === "/"
        : pathname === item.path || pathname.startsWith(item.path + "/"),
    )
    .sort((a, b) => b.path.length - a.path.length)[0];
  const currentPath = current?.path;
  useEffect(() => {
    if (!currentPath || currentPath === "/") return;
    setSaved((previous) => {
      if (previous.recent[0] === currentPath) return previous;
      const next = {
        ...previous,
        recent: [
          currentPath,
          ...previous.recent.filter((path) => path !== currentPath),
        ].slice(0, 5),
      };
      try {
        writeInterfaceOptions(me.user.id, next);
      } catch {
        /* No page data is persisted. */
      }
      return next;
    });
  }, [currentPath, me.user.id]);
  return {
    me,
    catalog,
    sections,
    destinations,
    options,
    change,
    active,
    current,
    message,
    toggleFavorite: (path: string) => {
      if (!allowed.has(path)) return;
      if (options.favorites.includes(path))
        change({
          favorites: options.favorites.filter((item) => item !== path),
        });
      else if (options.favorites.length < 5)
        change({ favorites: [...options.favorites, path] });
      else
        setMessage(
          "Puedes guardar hasta cinco favoritos. Retira uno para agregar otra página.",
        );
    },
  };
}
type NavigationModel = ReturnType<typeof useNavigationModel>;
const NavigationContext = createContext<NavigationModel | null>(null);
export function WorkspaceNavigationProvider({
  me,
  children,
}: {
  me: Me;
  children: ReactNode;
}) {
  return (
    <NavigationBoundary
      key={JSON.stringify([
        me.user.id,
        me.user.scope_id,
        api.sessionGeneration(),
        permissionsKey(me),
        configurationKey(me),
      ])}
      me={me}
    >
      {children}
    </NavigationBoundary>
  );
}
function NavigationBoundary({ me, children }: { me: Me; children: ReactNode }) {
  const value = useNavigationModel(me);
  return (
    <NavigationContext.Provider value={value}>
      {children}
    </NavigationContext.Provider>
  );
}
export function useWorkspaceNavigation() {
  const value = useContext(NavigationContext);
  if (!value) throw new Error("WorkspaceNavigationProvider requerido");
  return value;
}
export function useOptionalWorkspaceNavigation() {
  return useContext(NavigationContext);
}
