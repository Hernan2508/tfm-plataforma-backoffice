import { lazy } from "react";
import {
  type RouteObject,
  Navigate,
  useParams,
  useSearchParams,
} from "react-router";
import { useAuthenticatedSession } from "../../../../features/auth/SessionProvider";
import {
  configurationSection,
  configurationKey,
} from "../../../../shared/access/configuration";
import { Denied } from "../../../../shared/ui/feedback";
import { api } from "../../../../shared/api/accessClient";
import { permissionsKey } from "../../../../shared/access/permissions";
import { AreaRoute } from "../AreaRoute";
import { useOptionalWorkspaceNavigation } from "../../../layout/WorkspaceNavigation";

const ProfilePage = lazy(() =>
  import("../../../../features/profile/ProfilePage").then((module) => ({
    default: module.ProfilePage,
  })),
);
const ProfileSecurity = lazy(() =>
  import("../../../../features/profile/ProfileSecurity").then((module) => ({
    default: module.ProfileSecurity,
  })),
);
const OwnPermissionsPage = lazy(() =>
  import("../../../../features/profile/OwnPermissionsPage").then((module) => ({
    default: module.OwnPermissionsPage,
  })),
);
const AuditPage = lazy(() =>
  import("../../../../features/audit/AuditPage").then((module) => ({
    default: module.AuditPage,
  })),
);
const UsersWorkspaceRoute = lazy(() =>
  import("./UsersWorkspaceRoute").then((module) => ({
    default: module.UsersWorkspaceRoute,
  })),
);
const LegacyCapabilitiesRoute = lazy(() =>
  import("./UsersWorkspaceRoute").then((module) => ({
    default: module.LegacyCapabilitiesRoute,
  })),
);
function AuditRoute() {
  const { me } = useAuthenticatedSession();
  return configurationSection(me, "activity") ? (
    <AuditPage me={me} />
  ) : (
    <Denied />
  );
}
function ProfileRoute({ security = false }: { security?: boolean }) {
  const { me } = useAuthenticatedSession();
  const timeZone =
    useOptionalWorkspaceNavigation()?.options.personalTimeZone ??
    "America/Lima";
  const key = JSON.stringify([
    me.user.id,
    api.sessionGeneration(),
    permissionsKey(me),
    configurationKey(me),
  ]);
  if (!configurationSection(me, security ? "security" : "profile"))
    return <Denied />;
  return security ? (
    <ProfileSecurity key={key} timeZone={timeZone} />
  ) : (
    <ProfilePage key={key} timeZone={timeZone} />
  );
}
function OwnPermissionsRoute() {
  const { me } = useAuthenticatedSession();
  if (!configurationSection(me, "own_permissions")) return <Denied />;
  return (
    <OwnPermissionsPage
      key={JSON.stringify([
        me.user.id,
        api.sessionGeneration(),
        configurationKey(me),
      ])}
    />
  );
}
function UsersRoute() {
  const { me } = useAuthenticatedSession();
  const { id } = useParams();
  const [params] = useSearchParams();
  if (
    (id ?? params.get("person")) === me.user.id &&
    params.get("mode") === "permissions"
  )
    return <Navigate replace to="/permissions" />;
  if (!id && params.get("view") === "responsibilities" && params.has("master"))
    return <Navigate replace to={`/masters/responsibilities?${params}`} />;
  return configurationSection(me, "users") ? (
    <UsersWorkspaceRoute />
  ) : (
    <Denied />
  );
}
export const configurationRoutes: RouteObject[] = [
  { path: "/configuration", element: <AreaRoute section="configuration" /> },
  { path: "/profile", element: <ProfileRoute /> },
  { path: "/security", element: <ProfileRoute security /> },
  { path: "/permissions", element: <OwnPermissionsRoute /> },
  { path: "/users/:id?", element: <UsersRoute /> },
  { path: "/capabilities", element: <LegacyCapabilitiesRoute /> },
  { path: "/audit", element: <AuditRoute /> },
];
