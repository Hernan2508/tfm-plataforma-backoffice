import { rolePermissionPreset } from "./accessPresets";
import { accessPermissionKey } from "./organizationModel";
import type { components } from "../../contract";
import type { InvitationAssignment } from "./InvitationAreaAccess";
import "./PermissionSelectionSummary.css";

export function PermissionSelectionSummary({
  area,
  template,
  value,
}: {
  area: components["schemas"]["AccessManageableArea"];
  template: components["schemas"]["AccessRoleTemplate"];
  value: InvitationAssignment;
}) {
  const base = rolePermissionPreset(area, template);
  const keys = new Set(base.map(accessPermissionKey));
  const selected = new Set(value.permissions.map(accessPermissionKey));
  const retained = base.filter((permission) =>
    selected.has(accessPermissionKey(permission)),
  ).length;
  return (
    <section
      className="permission-selection-summary"
      aria-label="Resumen de permisos propuestos"
    >
      <h4>Acceso que estás proponiendo</h4>
      <dl>
        <div>
          <dt>Permisos seleccionados</dt>
          <dd>{selected.size}</dd>
        </div>
        <div>
          <dt>De la base del rol</dt>
          <dd>
            {retained} de {keys.size}
          </dd>
        </div>
        <div>
          <dt>Adicionales a la base</dt>
          <dd>{[...selected].filter((key) => !keys.has(key)).length}</dd>
        </div>
        <div>
          <dt>Puede conceder a otros</dt>
          <dd>
            {
              value.permissions.filter((permission) => permission.delegable)
                .length
            }
          </dd>
        </div>
      </dl>
      <p>
        La base del rol orienta la selección; no concede permisos por sí sola.
        El servidor comprueba el acceso permitido al confirmar.
      </p>
    </section>
  );
}
