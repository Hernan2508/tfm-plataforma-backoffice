import { lazy } from "react";
import { type RouteObject, useParams } from "react-router";
import { useAuthenticatedSession } from "../../../../features/auth/SessionProvider";
import { AreaRoute } from "../AreaRoute";
import { useNotifications } from "../../../../features/notifications/NotificationContext";
import { permissionsKey } from "../../../../shared/access/permissions";
import { useUsersCatalog } from "../configuration/useUsersCatalog";
import { Denied, PageHeading } from "../../../../shared/ui/feedback";

const CatalogPage = lazy(() =>
  import("../../../../features/catalog/CatalogPage").then((module) => ({
    default: module.CatalogPage,
  })),
);
const MasterPage = lazy(() =>
  import("../../../../features/masters/MasterPage").then((module) => ({
    default: module.MasterPage,
  })),
);
const MasterEditorPage = lazy(() =>
  import("../../../../features/masters/MasterEditorPage").then((module) => ({
    default: module.MasterEditorPage,
  })),
);
const MasterReadPage = lazy(() =>
  import("../../../../features/masters/MasterReadPage").then((module) => ({
    default: module.MasterReadPage,
  })),
);
const MasterResponsibilityPanel = lazy(() =>
  import("../../../../features/masters/MasterResponsibilityPanel").then(
    (module) => ({ default: module.MasterResponsibilityPanel }),
  ),
);

const OwnOperationsPage = lazy(() =>
  import("../../../../features/masters/OwnOperationsPage").then((module) => ({
    default: module.OwnOperationsPage,
  })),
);
function OperationsRoute() {
  const { me } = useAuthenticatedSession();
  return (
    <OwnOperationsPage key={`${me.user.id}:${permissionsKey(me)}`} me={me} />
  );
}
function CatalogRoute() {
  const { me } = useAuthenticatedSession();
  return <CatalogPage me={me} />;
}
function ResponsibilityRoute() {
  const { me } = useAuthenticatedSession();
  const catalog = useUsersCatalog(me);
  if (!me.capabilities.some((grant) => grant.capability === "masters.delegate"))
    return <Denied />;
  return (
    <>
      <PageHeading
        title="Responsables de maestras"
        detail="La responsabilidad y los permisos se gestionan por separado."
      />
      <MasterResponsibilityPanel
        me={me}
        loadMasters={catalog.load}
        onChanged={catalog.reload}
      />
    </>
  );
}
function MasterRoute() {
  const { me } = useAuthenticatedSession();
  const { masterId } = useParams();
  return (
    <MasterPage
      key={`${me.user.id}:${masterId}:${permissionsKey(me)}`}
      id={masterId!}
      me={me}
    />
  );
}
function ReadRoute({ kind }: { kind: "source" | "draft" | "version" }) {
  const { me } = useAuthenticatedSession();
  const { masterId, documentId } = useParams();
  return (
    <MasterReadPage
      key={`${me.user.id}:${masterId}:${documentId}:${permissionsKey(me)}`}
      masterId={masterId!}
      documentId={documentId!}
      kind={kind}
      me={me}
    />
  );
}
function EditorRoute({ mode }: { mode: "draft" | "version" | "import" }) {
  const { me } = useAuthenticatedSession();
  const { masterId, draftId, versionId, importId } = useParams();
  const notifications = useNotifications();
  const documentId =
    mode === "version" ? versionId : mode === "import" ? importId : draftId;
  return (
    <MasterEditorPage
      key={`${me.user.id}:${masterId}:${documentId}:${permissionsKey(me)}`}
      masterId={masterId!}
      documentId={documentId!}
      draftId={draftId}
      mode={mode}
      me={me}
      onPublished={() => notifications.refresh(true)}
    />
  );
}
export const masterRoutes: RouteObject[] = [
  { path: "/operations", element: <OperationsRoute /> },
  ...(["source", "draft", "version"] as const).map((kind) => ({
    path: `/masters/:masterId/${kind === "source" ? "sources" : kind === "draft" ? "drafts" : "versions"}/:documentId/view`,
    element: <ReadRoute kind={kind} />,
  })),
  { path: "/masters", element: <CatalogRoute /> },
  { path: "/masters/responsibilities", element: <ResponsibilityRoute /> },
  { path: "/masters/:masterId", element: <MasterRoute /> },
  {
    path: "/masters/:masterId/drafts/:draftId",
    element: <EditorRoute mode="draft" />,
  },
  {
    path: "/masters/:masterId/drafts/:draftId/imports/:importId",
    element: <EditorRoute mode="import" />,
  },
  {
    path: "/masters/:masterId/versions/:versionId",
    element: <EditorRoute mode="version" />,
  },
  { path: "/masters/drafts", element: <AreaRoute section="masters" /> },
  { path: "/masters/drafts/:slug", element: <AreaRoute section="masters" /> },
];
