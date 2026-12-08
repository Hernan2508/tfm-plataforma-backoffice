import type { ReactNode } from "react";
import { UiIcon, type IconName } from "../../shared/ui/UiIcon";
export function AccessInfoNote({
  children,
  icon = "shield",
}: {
  children: ReactNode;
  icon?: IconName;
}) {
  return (
    <div className="access-info-card" role="note">
      <UiIcon name={icon} />
      <p>{children}</p>
    </div>
  );
}
export function PreservedPermissionsNote({ count }: { count: number }) {
  if (!count) return null;
  return (
    <AccessInfoNote icon="lock">
      {count === 1
        ? "Se mantiene sin cambios 1 permiso anterior fuera de este catálogo. No se edita aquí."
        : `Se mantienen sin cambios ${count} permisos anteriores fuera de este catálogo. No se editan aquí.`}
    </AccessInfoNote>
  );
}
