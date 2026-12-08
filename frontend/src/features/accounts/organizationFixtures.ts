import type { Me, User } from "../../shared/api/accessClient";
import type { AccessManagement, AccessPreview } from "./organizationModel";
export const organizationUser: User = {
  id: "target",
  scope_id: "scope-a",
  display_name: "Persona sintética",
  first_name: "Persona",
  last_name: "Sintética",
  email: "persona@tfm.test",
  status: "active",
  created_at: "",
  updated_at: "",
  area_memberships: [
    {
      area: { id: "area-a", code: "AREA-A", name: "Área de prueba A" },
      role: null,
    },
  ],
};
const administrativeCapabilities = [
  "accounts.read",
  "accounts.update",
  "accounts.deactivate",
  "accounts.reactivate",
  "capabilities.read",
  "capabilities.grant",
  "capabilities.revoke",
] as const;
export const organizationMe: Me = {
  user: {
    ...organizationUser,
    id: "actor",
    area_memberships: [
      {
        area: { id: "area-a", code: "AREA-A", name: "Área de prueba A" },
        role: "administrator",
      },
    ],
  },
  session: { idle_expires_at: "", absolute_expires_at: "" },
  capabilities: administrativeCapabilities.map((capability) => ({
    id: capability,
    capability,
    user_id: "actor",
    scope_id: "scope-a",
    resource_id: null,
    delegable: true,
    granted_by: "actor",
    granted_at: "",
    effective_scope: "area",
  })),
  configuration: {
    sections: ["profile", "security", "own_permissions", "users", "activity"],
    contexts: [
      {
        scope_id: "scope-a",
        area: { id: "area-a", code: "AREA-A", name: "Área de prueba A" },
        role: "administrator",
        users_scope: "area",
        supervisor_id: null,
      },
    ],
    permission_groups: [
      {
        module: "configuration",
        scope_id: "scope-a",
        scope_name: "Área de prueba A",
        resource_id: null,
        resource_name: null,
        effective_scope: "area",
        capabilities: [...administrativeCapabilities],
      },
    ],
  },
};
export const organizationManagement: AccessManagement = {
  preserved_permission_ids: [],
  access_area: { id: "area-a", code: "AREA-A", name: "Área de prueba A" },
  invitation: {
    delivery: null,
    state: "unavailable",
    expires_at: null,
    activated_at: null,
    can_resend: false,
  },
  user_id: "target",
  revision: 4,
  primary_area: { id: "area-a", code: "AREA-A", name: "Área de prueba A" },
  memberships: [
    {
      id: "membership-a",
      area: { id: "area-a", code: "AREA-A", name: "Área de prueba A" },
      role: null,
    },
  ],
  manageable_areas: [
    {
      area: { id: "area-a", code: "AREA-A", name: "Área de prueba A" },
      available_permissions: [
        { capability: "accounts.read", resource_id: null, delegable: true },
      ],
      resources: [
        {
          id: "master-a",
          name: "Maestra sintética A",
          available_permissions: [
            {
              capability: "masters.read",
              resource_id: "master-a",
              delegable: true,
            },
            {
              capability: "masters.edit",
              resource_id: "master-a",
              delegable: false,
            },
          ],
        },
      ],
    },
    {
      area: { id: "area-b", code: "AREA-B", name: "Área de prueba B" },
      available_permissions: [],
      resources: [],
    },
  ],
  role_templates: [
    {
      role: "viewer",
      version: 3,
      scope_capabilities: [],
      resource_capabilities: ["masters.read"],
      delegable_capabilities: [],
    },
    {
      role: "administrator",
      version: 5,
      scope_capabilities: ["accounts.read"],
      resource_capabilities: ["masters.read", "masters.edit"],
      delegable_capabilities: ["accounts.read", "masters.edit"],
    },
  ],
  permissions: [],
  available_actions: ["preview", "confirm", "archive"],
  blockers: [],
};
export const organizationPreview: AccessPreview = {
  revision: 4,
  mode: "permissions",
  plan_hash: "plan-sintetico",
  can_confirm: true,
  blockers: [],
  effects: {
    primary_area_before: organizationManagement.primary_area,
    primary_area_after: organizationManagement.manageable_areas[0].area,
    memberships_before: organizationManagement.memberships,
    memberships_after: [
      { area: organizationManagement.manageable_areas[0].area, role: "viewer" },
    ],
    grants_to_add: [
      { capability: "masters.read", resource_id: "master-a", delegable: false },
    ],
    grants_to_revoke: [],
    sessions_to_close: 2,
    links_to_invalidate: 1,
    assignment_count_to_end: 0,
    assignments_to_end: [],
  },
};
