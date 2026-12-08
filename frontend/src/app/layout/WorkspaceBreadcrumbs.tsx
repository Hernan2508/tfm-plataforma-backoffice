import { useLocation } from "react-router";
import { Breadcrumbs } from "../../shared/ui/Breadcrumbs";
import { useWorkspaceNavigation } from "./WorkspaceNavigation";
export function WorkspaceBreadcrumbs() {
  const { pathname } = useLocation();
  const model = useWorkspaceNavigation();
  if (
    (pathname.startsWith("/masters/") &&
      !pathname.startsWith("/masters/responsibilities")) ||
    pathname === "/docs"
  )
    return null;
  if (pathname === "/") return <Breadcrumbs items={[{ label: "Inicio" }]} />;
  const section = model.sections.find((item) => item.id === model.active);
  const current = model.current;
  if (!current) return null;
  return (
    <Breadcrumbs
      items={[
        { label: "Inicio", path: "/" },
        ...(section && section.path !== current.path
          ? [{ label: section.label, path: section.path }]
          : []),
        {
          label: pathname.startsWith("/users/")
            ? "Detalle de usuario"
            : pathname.startsWith("/masters/responsibilities")
              ? "Responsabilidades"
              : current.label,
        },
      ]}
    />
  );
}
