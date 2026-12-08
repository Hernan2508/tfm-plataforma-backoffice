import type { components } from "../../contract";
export type AccessManagement = components["schemas"]["AccessManagement"];
export type AccessPermission = components["schemas"]["AccessPermission"];
export type AccessProposal = components["schemas"]["AccessManagementProposal"];
export type AccessPreview = components["schemas"]["AccessManagementPreview"];
export const accessPermissionKey = (permission: AccessPermission) =>
  JSON.stringify([permission.capability, permission.resource_id]);
