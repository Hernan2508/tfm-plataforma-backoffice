import type { components } from "../../contract";
import { labels } from "../../shared/access/permissions";
import { membershipRoleLabel } from "../../shared/ui/UserAreas";
import type { InvitationAssignment } from "./InvitationAreaAccess";
export function InvitationReview({
  areas,
  assignments,
}: {
  areas: components["schemas"]["AccessManageableArea"][];
  assignments: InvitationAssignment[];
}) {
  return (
    <section
      className="invitation-review"
      aria-label="Resumen de la invitación"
    >
      <h3>Revisa el acceso antes de enviar</h3>
      {assignments.map((assignment) => {
        const area = areas.find((area) => area.area.id === assignment.area_id);
        if (!area) return null;
        return (
          <div key={assignment.area_id}>
            <h4>
              {area.area.code} ·{" "}
              {assignment.role
                ? membershipRoleLabel(assignment.role)
                : "Rol pendiente"}
            </h4>
            {assignment.permissions.length ? (
              <ul>
                {assignment.permissions.map((permission) => (
                  <li
                    key={JSON.stringify([
                      permission.capability,
                      permission.resource_id,
                    ])}
                  >
                    {labels[permission.capability]} ·{" "}
                    {permission.resource_id
                      ? (area.resources.find(
                          (resource) => resource.id === permission.resource_id,
                        )?.name ?? "Maestra no identificada")
                      : `Área ${area.area.code}`}
                    {permission.delegable ? " · Puede conceder a otros" : ""}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">
                Sin permisos seleccionados en esta área. Si no seleccionas
                permisos en ninguna, la cuenta sólo tendrá sus secciones
                personales hasta asignar acceso.
              </p>
            )}
          </div>
        );
      })}
    </section>
  );
}
