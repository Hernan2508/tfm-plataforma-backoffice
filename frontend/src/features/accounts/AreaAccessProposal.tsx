import { PreservedPermissionsNote } from "./AccessInfoNote";
import { useState } from "react";
import { Form } from "../../shared/ui/forms";
import { AccessFormActions } from "./AccessFormActions";
import {
  preservedPermissions,
  withPreservedPermissions,
} from "./accessPresets";
import {
  InvitationAreaAccess,
  type InvitationAssignment,
} from "./InvitationAreaAccess";
import type { AccessManagement, AccessProposal } from "./organizationModel";
export function AreaAccessProposal({
  management,
  initial,
  busy,
  onDirty,
  onPreview,
  onDiscard,
}: {
  management: AccessManagement;
  initial?: AccessProposal;
  busy: boolean;
  onDirty: (dirty: boolean) => void;
  onPreview: (proposal: AccessProposal) => Promise<void>;
  onDiscard?: () => void;
}) {
  const area = management.manageable_areas.find(
    (option) => option.area.id === management.access_area?.id,
  );
  const active = initial?.mode === "area_access" ? initial : undefined;
  const preserved = preservedPermissions(management);
  const role =
    management.memberships.find(
      (member) => member.area.id === management.access_area?.id,
    )?.role ?? undefined;
  const [value, setValue] = useState<InvitationAssignment>({
    area_id: management.access_area?.id ?? "",
    role: active?.role ?? role,
    permissions:
      active?.permissions ??
      management.permissions.map(({ capability, resource_id, delegable }) => ({
        capability,
        resource_id,
        delegable,
      })),
  });
  if (!area) return <p>No hay opciones autorizadas para esta área.</p>;
  return (
    <Form
      text="Revisar cambios de rol y permisos"
      submitIcon="eye"
      submitButton={false}
      success={false}
      reset={false}
      disabled={busy}
      validate={() =>
        value.role
          ? undefined
          : { message: "Selecciona un rol para esta área.", fields: {} }
      }
      submit={async () => {
        if (!value.role) return;
        await onPreview({
          mode: "area_access",
          expected_revision: management.revision,
          area_id: area.area.id,
          role: value.role,
          permissions: value.permissions,
        });
      }}
    >
      <InvitationAreaAccess
        area={area}
        templates={management.role_templates}
        value={value}
        onChange={(next) => {
          setValue({
            ...next,
            permissions: withPreservedPermissions(next.permissions, preserved),
          });
          onDirty(true);
        }}
      />
      <PreservedPermissionsNote count={preserved.length} />
      <AccessFormActions
        label="Revisar cambios de rol y permisos"
        busy={busy}
        onDiscard={onDiscard}
      />
    </Form>
  );
}
