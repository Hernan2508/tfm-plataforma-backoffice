import { PreservedPermissionsNote } from "./AccessInfoNote";
import { useState } from "react";
import type { User } from "../../shared/api/accessClient";
import { Form } from "../../shared/ui/forms";
import { AccessPermissionChoices } from "./AccessPermissionChoices";
import { AreaAccessProposal } from "./AreaAccessProposal";
import { AccessFormActions } from "./AccessFormActions";
import {
  areaPermissionOptions,
  preservedPermissions,
  withPreservedPermissions,
} from "./accessPresets";
import { membershipRoleLabel } from "../../shared/ui/UserAreas";
import {
  type AccessManagement,
  type AccessPermission,
  type AccessProposal,
} from "./organizationModel";
export function OrganizationProposal({
  management,
  user,
  busy,
  initial,
  onDirty,
  onPreview,
  onDiscard,
}: {
  management: AccessManagement;
  user: User;
  busy: boolean;
  initial?: AccessProposal;
  onDirty: (dirty: boolean) => void;
  onPreview: (proposal: AccessProposal) => Promise<void>;
  onDiscard?: () => void;
}) {
  if (management.available_actions.includes("update_area_access"))
    return (
      <AreaAccessProposal
        management={management}
        initial={initial}
        busy={busy}
        onDirty={onDirty}
        onPreview={onPreview}
        onDiscard={onDiscard}
      />
    );
  return (
    <LegacyPermissions
      management={management}
      user={user}
      initial={initial}
      busy={busy}
      onDirty={onDirty}
      onPreview={onPreview}
      onDiscard={onDiscard}
    />
  );
}
function LegacyPermissions({
  management,
  user,
  busy,
  initial,
  onDirty,
  onPreview,
  onDiscard,
}: Parameters<typeof OrganizationProposal>[0]) {
  const preserved = preservedPermissions(management);
  const area = management.manageable_areas.find(
    (option) =>
      option.area.id ===
      (management.access_area?.id ?? management.primary_area?.id),
  );
  const [selected, setSelected] = useState<AccessPermission[]>(
    initial?.permissions ??
      management.permissions.map(({ capability, resource_id, delegable }) => ({
        capability,
        resource_id,
        delegable,
      })),
  );
  const options = area ? areaPermissionOptions(area) : [];
  if (!management.available_actions.includes("preview"))
    return <ReadonlyPermissions management={management} user={user} />;
  if (!area) return <p>No hay permisos administrables en el área actual.</p>;
  return (
    <Form
      text="Revisar cambios de permisos"
      submitIcon="eye"
      submitButton={false}
      success={false}
      reset={false}
      disabled={busy || !management.available_actions.includes("preview")}
      submit={async () =>
        onPreview({
          mode: "permissions",
          expected_revision: management.revision,
          permissions: selected,
        })
      }
    >
      <h3>Permisos por módulo</h3>
      <p className="muted">
        Rol:{" "}
        {membershipRoleLabel(
          management.memberships.find(
            (member) =>
              member.area.id ===
              (management.access_area?.id ?? management.primary_area?.id),
          )?.role ?? null,
        )}
        . El rol no es editable con las opciones actuales.
      </p>
      <p className="muted">
        Los permisos asignados se usan dentro de lo permitido por el rol y el
        área de la persona. Revisa los cambios antes de confirmar. El área y el
        rol se conservan.
      </p>
      <AccessPermissionChoices
        options={options}
        resources={area.resources}
        areaLabel={area.area.code}
        selected={selected}
        onChange={(value) => {
          setSelected(withPreservedPermissions(value, preserved));
          onDirty(true);
        }}
      />
      <PreservedPermissionsNote count={preserved.length} />
      <AccessFormActions
        label="Revisar cambios de permisos"
        busy={busy}
        onDiscard={onDiscard}
      />
    </Form>
  );
}
function ReadonlyPermissions({
  management,
}: Pick<Parameters<typeof OrganizationProposal>[0], "management" | "user">) {
  const preservedIds = new Set(management.preserved_permission_ids);
  const grants = management.permissions.filter(
    (grant) => !preservedIds.has(grant.id),
  );
  const resources = management.manageable_areas.flatMap(
    (area) => area.resources,
  );
  const permissions = grants.map(({ capability, resource_id, delegable }) => ({
    capability,
    resource_id,
    delegable,
  }));
  return (
    <section>
      <h3>Permisos por módulo</h3>
      <p className="muted">
        Solo consulta. No tienes acciones de modificación disponibles.
      </p>
      <PreservedPermissionsNote count={preservedIds.size} />
      <AccessPermissionChoices
        options={permissions}
        resources={resources}
        selected={permissions}
        disabled
        onChange={() => {}}
      />
      {!grants.length && !preservedIds.size && (
        <p>No hay permisos asignados en esta área.</p>
      )}
    </section>
  );
}
