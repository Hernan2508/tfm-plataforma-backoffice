import type { components } from "../../contract";
import { accessPermissionKey } from "./organizationModel";
import type { AccessManagement, AccessPermission } from "./organizationModel";
type Area = components["schemas"]["AccessManageableArea"];
type Template = components["schemas"]["AccessRoleTemplate"];
export function preservedPermissions(management: AccessManagement) {
  const ids = new Set(management.preserved_permission_ids);
  return management.permissions
    .filter((permission) => ids.has(permission.id))
    .map(({ capability, resource_id, delegable }) => ({
      capability,
      resource_id,
      delegable,
    }));
}
export function withPreservedPermissions(
  selected: AccessPermission[],
  preserved: AccessPermission[],
) {
  const keys = new Set(preserved.map(accessPermissionKey));
  return [
    ...selected.filter(
      (permission) => !keys.has(accessPermissionKey(permission)),
    ),
    ...preserved,
  ];
}
export function areaPermissionOptions(area: Area) {
  const options = [
    ...area.available_permissions.filter(
      (permission) => permission.resource_id === null,
    ),
    ...area.resources.flatMap((resource) => resource.available_permissions),
  ];
  return options.filter(
    (option, index) =>
      options.findIndex(
        (candidate) =>
          accessPermissionKey(candidate) === accessPermissionKey(option),
      ) === index,
  );
}
export function rolePermissionPreset(area: Area, template: Template) {
  return areaPermissionOptions(area)
    .filter(
      (option) =>
        template.role === "administrator" ||
        (option.resource_id === null
          ? template.scope_capabilities
          : template.resource_capabilities
        ).includes(option.capability),
    )
    .map((option) => ({
      ...option,
      delegable: template.role === "administrator" && option.delegable,
    }));
}
