import { useParams, useSearchParams, Navigate } from "react-router";
import { useAuthenticatedSession } from "../../../../features/auth/SessionProvider";
import { AccountsPage } from "../../../../features/accounts/AccountsPage";
import { AccessRequestsWorkspace } from "../../../../features/accounts/AccessRequestsWorkspace";
import { OrganizationEditor } from "../../../../features/accounts/OrganizationEditor";
import type {
  AccountPermissionsContext,
  AccountModalMode,
} from "../../../../features/accounts/interactionTypes";
import { MasterResponsibilityPanel } from "../../../../features/masters/MasterResponsibilityPanel";
import { configurationKey } from "../../../../shared/access/configuration";
import { can, permissionsKey } from "../../../../shared/access/permissions";
import { api, type Me } from "../../../../shared/api/accessClient";
import { useUsersCatalog } from "./useUsersCatalog";
import { UiIcon } from "../../../../shared/ui/UiIcon";
import { useNotifications } from "../../../../features/notifications/NotificationContext";
import { useEffect, useState } from "react";
import type { User } from "../../../../shared/api/accessClient";
import { canReadPersonActivity } from "../../../../shared/access/personActivity";
import { PersonActivityDialog } from "../../../../features/audit/PersonActivityDialog";
function TargetPermissions({
  me,
  context,
}: {
  me: Me;
  context: AccountPermissionsContext;
}) {
  return (
    <OrganizationEditor
      purpose="permissions"
      me={me}
      user={context.user}
      onDirty={context.onDirty}
      onBusy={context.onBusy}
      onDenied={context.onDenied}
      onSaved={async (user, message) => {
        await context.onChanged(user);
        if (message) context.onMessage?.(message);
      }}
    />
  );
}
export function UsersWorkspaceRoute() {
  const { me: sessionMe, navigate, refresh } = useAuthenticatedSession();
  const { refreshAfterOperation } = useNotifications();
  const me = sessionMe;
  const activityContext = JSON.stringify([
    me.user.id,
    api.sessionGeneration(),
    permissionsKey(me),
    configurationKey(me),
  ]);
  const [activity, setActivity] = useState<{ context: string; user: User }>();
  useEffect(() => setActivity(undefined), [activityContext]);
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const catalog = useUsersCatalog(me);
  const navigateUsers = (path: string) => {
    if (path !== "/users" && !path.startsWith("/users/")) {
      navigate(path);
      return;
    }
    const [pathname, query] = path.split("?");
    const next = new URLSearchParams(params);
    next.delete("person");
    next.delete("mode");
    new URLSearchParams(query).forEach((value, key) => next.set(key, value));
    navigate(`${pathname}${next.size ? `?${next}` : ""}`);
  };
  const mode = params.get("mode");
  const requestedMode: AccountModalMode =
    mode === "edit" || mode === "archive" || mode === "permissions"
      ? mode
      : "view";
  const responsibility = (
    <MasterResponsibilityPanel
      me={me}
      loadMasters={catalog.load}
      onChanged={catalog.reload}
    />
  );
  return (
    <>
      <AccessRequestsWorkspace
        me={me}
        requested={params.get("tab") === "access-requests"}
        personOpen={!!(id || params.get("person"))}
        onTab={(requests) => {
          const next = new URLSearchParams(params);
          if (requests) next.set("tab", "access-requests");
          else next.delete("tab");
          setParams(next);
        }}
      >
        <AccountsPage
          key={JSON.stringify([
            me.user.id,
            api.sessionGeneration(),
            permissionsKey(me),
            configurationKey(me),
          ])}
          me={me}
          onActivity={(user) => {
            if (canReadPersonActivity(me, user))
              setActivity({ context: activityContext, user });
          }}
          selectedId={
            can(me, "accounts.read")
              ? (id ?? params.get("person") ?? undefined)
              : undefined
          }
          requestedMode={requestedMode}
          navigate={navigateUsers}
          refresh={refresh}
          notifyOperation={refreshAfterOperation}
          responsibilities={catalog.projection}
          responsibilityPanel={
            can(me, "accounts.read") &&
            me.capabilities.some(
              (grant) => grant.capability === "masters.delegate",
            ) ? (
              <section>
                <button
                  className="secondary account-responsibility-toggle"
                  aria-expanded={params.get("view") === "responsibilities"}
                  onClick={() => {
                    const next = new URLSearchParams(params);
                    if (next.get("view") === "responsibilities")
                      next.delete("view");
                    else next.set("view", "responsibilities");
                    setParams(next);
                  }}
                >
                  <UiIcon name="catalog" /> Gestionar responsables de maestras
                </button>
                {params.get("view") === "responsibilities" && responsibility}
              </section>
            ) : undefined
          }
          renderPermissionsPanel={(context) => (
            <TargetPermissions me={me} context={context} />
          )}
        />
      </AccessRequestsWorkspace>
      {activity?.context === activityContext &&
        canReadPersonActivity(me, activity.user) && (
          <PersonActivityDialog
            me={me}
            person={activity.user}
            onClose={() => setActivity(undefined)}
          />
        )}
    </>
  );
}
export function LegacyCapabilitiesRoute() {
  const { me } = useAuthenticatedSession();
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  if (next.has("master"))
    return <Navigate replace to={`/masters/responsibilities?${next}`} />;
  if (next.get("person") === me.user.id && !next.has("master"))
    return <Navigate replace to="/permissions" />;
  return <Navigate replace to={`/users${next.size ? `?${next}` : ""}`} />;
}
