import { useState } from "react";
import type { User } from "../../shared/api/accessClient";
import { Field, Form, Select } from "../../shared/ui/forms";
import type { AccessManagement, AccessProposal } from "./organizationModel";
import { AccessFormActions } from "./AccessFormActions";
export function AccountOrganizationProposal({
  management,
  user,
  busy,
  initial,
  onDirty,
  onPreview,
  onDiscard,
}: {
  management: AccessManagement;
  user: Pick<User, "scope_id">;
  busy: boolean;
  initial?: AccessProposal;
  onDirty: (dirty: boolean) => void;
  onPreview: (proposal: AccessProposal) => Promise<void>;
  onDiscard?: () => void;
}) {
  const organizationInitial =
    initial && "area_id" in initial ? initial : undefined;
  const [areaId, setAreaId] = useState(
    organizationInitial?.area_id ?? management.primary_area?.id ?? "",
  );
  const role =
    management.memberships.find(
      (member) => member.area.id === management.primary_area?.id,
    )?.role ?? undefined;
  const moving = areaId !== management.primary_area?.id;
  return (
    <Form
      submitIcon="eye"
      submitButton={false}
      text="Revisar efectos antes de guardar"
      success={false}
      reset={false}
      disabled={busy || !management.available_actions.includes("preview")}
      validate={(values) =>
        values.reason.trim()
          ? undefined
          : {
              message: "Completa el motivo del cambio.",
              fields: { reason: ["Escribe un motivo."] },
            }
      }
      submit={async (values) => {
        if (!role)
          throw new Error("Selecciona un rol antes de revisar los cambios.");
        await onPreview({
          expected_revision: management.revision,
          area_id: areaId,
          role,
          reason: values.reason.trim(),
          permissions: moving
            ? []
            : management.permissions
                .filter((grant) => grant.scope_id === user.scope_id)
                .map(({ capability, resource_id, delegable }) => ({
                  capability,
                  resource_id,
                  delegable,
                })),
        });
      }}
    >
      <h3>Área principal</h3>
      <Select
        name="area_id"
        label="Área principal"
        value={areaId}
        onChange={(value) => {
          setAreaId(value);
          onDirty(true);
        }}
      >
        <option value="">Selecciona un área administrable</option>
        {management.manageable_areas.map((option) => (
          <option key={option.area.id} value={option.area.id}>
            {option.area.name}
          </option>
        ))}
      </Select>
      <p className={moving ? "notice" : "muted"}>
        {moving
          ? "El traslado retirará los permisos del área de origen y no copiará permisos al destino. Revisa las bajas, sesiones y enlaces antes de confirmar. Después podrás asignar accesos desde Permisos."
          : "El área principal se conserva. Los roles y permisos se editan desde Roles y permisos."}
      </p>
      <Field
        name="reason"
        label="Motivo del cambio de acceso"
        maxLength={500}
        defaultValue={initial?.reason}
        onChange={() => onDirty(true)}
      />
      <AccessFormActions
        label="Revisar efectos antes de guardar"
        busy={busy}
        onDiscard={onDiscard}
      />
    </Form>
  );
}
