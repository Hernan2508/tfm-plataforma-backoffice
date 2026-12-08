import { AccessInfoNote } from "./AccessInfoNote";
import { PermissionSelectionSummary } from "./PermissionSelectionSummary";
import type { components } from "../../contract";
import { membershipRoleLabel } from "../../shared/ui/UserAreas";
import { Select } from "../../shared/ui/forms";
import { UiIcon } from "../../shared/ui/UiIcon";
import { AccessPermissionChoices } from "./AccessPermissionChoices";
import type { AccessPermission } from "./organizationModel";
import { areaPermissionOptions, rolePermissionPreset } from "./accessPresets";
type Area = components["schemas"]["AccessManageableArea"];
type Template = components["schemas"]["AccessRoleTemplate"];
export type InvitationAssignment = {
  area_id: string;
  role?: Template["role"];
  permissions: AccessPermission[];
};
export function InvitationAreaAccess({
  area,
  templates,
  value,
  onChange,
}: {
  area: Area;
  templates: Template[];
  value: InvitationAssignment;
  onChange: (value: InvitationAssignment) => void;
}) {
  const template = templates.find((template) => template.role === value.role);
  const options = areaPermissionOptions(area);
  return (
    <section
      className="invitation-area-access"
      aria-label={`Acceso en ${area.area.code}`}
    >
      <h3>
        <UiIcon name="shield" /> {area.area.code}
      </h3>
      <Select
        name={`role_${area.area.id}`}
        label={`Rol en ${area.area.code}`}
        value={value.role ?? ""}
        required={false}
        onChange={(role) =>
          onChange({
            area_id: value.area_id,
            role: templates.find((template) => template.role === role)?.role,
            permissions:
              role === "administrator"
                ? rolePermissionPreset(
                    area,
                    templates.find((template) => template.role === role)!,
                  )
                : [],
          })
        }
      >
        <option value="">Selecciona un rol</option>
        {templates.map((template) => (
          <option key={template.role} value={template.role}>
            {membershipRoleLabel(template.role)}
          </option>
        ))}
      </Select>
      {template && (
        <>
          <PermissionSelectionSummary
            area={area}
            template={template}
            value={value}
          />
          {template.role === "administrator" ? (
            <AccessInfoNote>
              Al elegir Administrador se proponen los permisos autorizados del
              área y su delegación permitida. Revisa antes de guardar.
            </AccessInfoNote>
          ) : (
            <>
              {areaPermissionOptions(area).length > 0 && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() =>
                    onChange({
                      ...value,
                      permissions: rolePermissionPreset(area, template),
                    })
                  }
                >
                  <UiIcon name="shield" />
                  Proponer permisos base de {membershipRoleLabel(template.role)}
                </button>
              )}
              <p className="muted">
                La base del rol es una propuesta: revisa los permisos
                seleccionados. Permitir que conceda una acción a otros requiere
                marcarlo expresamente.
              </p>
            </>
          )}
          <AccessPermissionChoices
            options={options}
            resources={area.resources}
            areaLabel={area.area.code}
            selected={value.permissions}
            onChange={(permissions) => onChange({ ...value, permissions })}
          />
          {!areaPermissionOptions(area).length && (
            <p className="muted">
              No hay permisos delegables disponibles en esta área.
            </p>
          )}
        </>
      )}
    </section>
  );
}
