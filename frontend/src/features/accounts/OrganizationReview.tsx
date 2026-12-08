import { PreservedPermissionsNote } from "./AccessInfoNote";
import type { Me } from "../../shared/api/accessClient";
import { labels, scopeLabel } from "../../shared/access/permissions";
import { Form } from "../../shared/ui/forms";
import { membershipRoleLabel } from "../../shared/ui/UserAreas";
import { useId } from "react";
import { AccessFormActions } from "./AccessFormActions";
import { preservedPermissions } from "./accessPresets";
import { accessPermissionKey } from "./organizationModel";
import type {
  AccessManagement,
  AccessPermission,
  AccessPreview,
  AccessProposal,
} from "./organizationModel";
export function OrganizationReview({
  management,
  me,
  proposal,
  preview,
  busy,
  uncertain,
  onConfirm,
  onBack,
  purpose = "permissions",
}: {
  management: AccessManagement;
  me: Me;
  proposal: AccessProposal;
  preview: AccessPreview;
  busy: boolean;
  uncertain: boolean;
  onConfirm: () => Promise<void>;
  onBack: () => void;
  purpose?: "organization" | "permissions";
}) {
  const formId = useId();
  const resources = new Map(
    management.manageable_areas.flatMap((area) =>
      area.resources.map((resource) => [resource.id, resource.name] as const),
    ),
  );
  const name = (permission: AccessPermission) =>
    `${permission.capability === "masters.delegate" ? "Cambiar responsable" : labels[permission.capability]} · ${permission.resource_id ? (resources.get(permission.resource_id) ?? "Maestra no consultable") : "Área completa"}${permission.delegable ? " · Puede conceder a otros" : ""}`;
  const unexpectedDelta =
    purpose === "organization" &&
    preview.effects.primary_area_before?.id ===
      preview.effects.primary_area_after.id &&
    (preview.effects.grants_to_add.length > 0 ||
      preview.effects.grants_to_revoke.length > 0);
  const areaAccess = proposal.mode === "area_access";
  const editedArea = areaAccess
    ? management.memberships.find(
        (member) => member.area.id === proposal.area_id,
      )?.area
    : undefined;
  const previousRole = areaAccess
    ? (preview.effects.memberships_before.find(
        (member) => member.area.id === proposal.area_id,
      )?.role ?? null)
    : null;
  const role =
    "role" in proposal
      ? proposal.role
      : (management.memberships.find(
          (member) =>
            member.area.id ===
            (management.access_area?.id ?? management.primary_area?.id),
        )?.role ?? null);
  const confirmDisabled =
    busy ||
    uncertain ||
    !preview.can_confirm ||
    !management.available_actions.includes("confirm") ||
    !!preview.blockers.length ||
    unexpectedDelta;
  const confirmLabel = areaAccess
    ? "Confirmar rol y permisos"
    : purpose === "organization"
      ? "Confirmar área principal"
      : "Confirmar permisos";
  const sameArea =
    proposal.mode === "permissions" ||
    areaAccess ||
    ("area_id" in proposal && proposal.area_id === management.primary_area?.id);
  const preserved = sameArea ? preservedPermissions(management) : [];
  const preservedKeys = new Set(preserved.map(accessPermissionKey));
  const editableFinal = proposal.permissions.filter(
    (permission) => !preservedKeys.has(accessPermissionKey(permission)),
  );
  return (
    <section className="organization-review">
      <h3>Revisar efectos del cambio</h3>
      <dl className="account-data">
        <div>
          <dt>
            {areaAccess
              ? "Área editada"
              : purpose === "permissions"
                ? "Área actual"
                : "Área anterior"}
          </dt>
          <dd>
            {areaAccess
              ? (editedArea?.code ?? "Área sin identificar")
              : (preview.effects.primary_area_before?.name ??
                "Sin área asignada")}
          </dd>
        </div>
        {purpose === "organization" && (
          <div>
            <dt>Área propuesta</dt>
            <dd>{preview.effects.primary_area_after.name}</dd>
          </div>
        )}
        {areaAccess && (
          <div>
            <dt>Rol anterior</dt>
            <dd>{membershipRoleLabel(previousRole)}</dd>
          </div>
        )}
        <div>
          <dt>
            {areaAccess
              ? "Rol propuesto"
              : purpose === "permissions"
                ? "Rol actual"
                : "Rol conservado"}
          </dt>
          <dd>{membershipRoleLabel(role ?? null)}</dd>
        </div>
        <div>
          <dt>Sesiones que se cerrarán</dt>
          <dd>{preview.effects.sessions_to_close}</dd>
        </div>
        <div>
          <dt>Enlaces que se invalidarán</dt>
          <dd>{preview.effects.links_to_invalidate}</dd>
        </div>
        <div>
          <dt>Asignaciones de grupo que finalizarán</dt>
          <dd>{preview.effects.assignment_count_to_end}</dd>
        </div>
        {proposal.reason && (
          <div>
            <dt>Motivo</dt>
            <dd>{proposal.reason}</dd>
          </div>
        )}
      </dl>
      <section className="organization-changes">
        <h4>Altas de permisos ({preview.effects.grants_to_add.length})</h4>
        {preview.effects.grants_to_add.length ? (
          <ul>
            {preview.effects.grants_to_add.map((permission) => (
              <li
                key={JSON.stringify([
                  permission.capability,
                  permission.resource_id,
                ])}
              >
                {name(permission)}
              </li>
            ))}
          </ul>
        ) : (
          <p>No se añaden permisos.</p>
        )}
      </section>
      <section className="organization-changes">
        <h4>Bajas de permisos ({preview.effects.grants_to_revoke.length})</h4>
        {preview.effects.grants_to_revoke.length ? (
          <ul>
            {preview.effects.grants_to_revoke.map((grant) => (
              <li key={grant.id}>
                {name(grant)} · {scopeLabel(grant.scope_id, me)}
              </li>
            ))}
          </ul>
        ) : (
          <p>No se retiran permisos.</p>
        )}
      </section>
      <details>
        <summary>
          Todos los permisos finales ({proposal.permissions.length})
        </summary>
        <PreservedPermissionsNote count={preserved.length} />
        {editableFinal.length ? (
          <ul>
            {editableFinal.map((permission) => (
              <li
                key={JSON.stringify([
                  permission.capability,
                  permission.resource_id,
                ])}
              >
                {name(permission)}
              </li>
            ))}
          </ul>
        ) : (
          !preserved.length && <p>La cuenta quedará sin permisos asignados.</p>
        )}
      </details>
      {preview.blockers.map((blocker, index) => (
        <p className="notice error" key={`${blocker.code}-${index}`}>
          {blocker.message}
        </p>
      ))}
      {unexpectedDelta && (
        <p className="notice error" role="alert">
          La revisión incluye cambios de permisos inesperados para la misma
          área. Actualiza el estado y revisa los accesos desde Permisos; no se
          confirmará este cambio de rol.
        </p>
      )}
      <Form
        id={formId}
        submitButton={false}
        reset={false}
        success={false}
        disabled={confirmDisabled}
        submit={onConfirm}
      >
        <label className="check">
          <input type="checkbox" required />
          He revisado el área, el rol, las altas, las bajas y el cierre de
          sesiones, enlaces y asignaciones de grupo.
        </label>
      </Form>
      <AccessFormActions
        label={confirmLabel}
        busy={busy}
        submitDisabled={confirmDisabled}
        formId={formId}
        onDiscard={onBack}
        discardLabel="Volver a la propuesta"
      />
    </section>
  );
}
