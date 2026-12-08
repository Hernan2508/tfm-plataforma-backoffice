import { useUserTableDensity } from "./userTableDensity";
import { revealFocusedControl } from "../../shared/ui/revealFocusedControl";
import { api, type Me, type User } from "../../shared/api/accessClient";
import { can, permissionsKey } from "../../shared/access/permissions";
import { canReadPersonActivity } from "../../shared/access/personActivity";
import { IdentityAvatar } from "../../shared/ui/IdentityAvatar";
import { UserStatusBadge } from "../../shared/ui/SemanticBadge";
import { UserAreaAssignments } from "../../shared/ui/UserAreas";
import { AccessHelp } from "../../shared/ui/AccessHelp";
import {
  TableIconAction,
  TableActionLegend,
} from "../../shared/ui/TableActions";
import {
  AccountResponsibilities,
  type UserResponsibilities,
} from "./AccountResponsibilities";
import type { AccountModalMode } from "./interactionTypes";
import {
  useTableColumns,
  TableColumnHeader,
  ColumnVisibility,
} from "../../shared/ui/TableColumns";
import { AccountSupervisorCell } from "./AccountSupervisorCell";
import {
  configurationAreaAdmin,
  configurationKey,
  configurationSection,
} from "../../shared/access/configuration";
const supervisorAdminCapabilities = [
  "accounts.read",
  "accounts.create",
  "accounts.reactivate",
  "capabilities.read",
  "capabilities.grant",
  "capabilities.revoke",
] as const;
function canConsultSupervisor(me: Me, scopeId: string) {
  return (
    configurationAreaAdmin(me, scopeId) &&
    me.configuration.contexts.some(
      (context) =>
        context.scope_id === scopeId && context.role === "administrator",
    ) &&
    can(me, "accounts.update", scopeId) &&
    supervisorAdminCapabilities.every((capability) =>
      me.capabilities.some(
        (grant) =>
          grant.capability === capability &&
          grant.scope_id === scopeId &&
          grant.resource_id === null &&
          grant.delegable,
      ),
    )
  );
}
const definitions = [
  { id: "identity", label: "Identidad", width: 280, essential: true },
  { id: "area_role", label: "Área y rol", width: 280 },
  { id: "status", label: "Estado", width: 150 },
  { id: "responsibility", label: "Responsable de", width: 250 },
  { id: "supervisor", label: "Equipo y supervisor", width: 250 },
  {
    id: "actions",
    label: "Acciones",
    width: 240,
    minWidth: 240,
    essential: true,
  },
];
export function AccountsTable({
  users,
  me,
  busy,
  responsibilities,
  permissions,
  onOpen,
  onProfile,
  selectedId,
  onReset,
  onActivity,
}: {
  users: User[];
  me: Me;
  busy: boolean;
  responsibilities?: UserResponsibilities;
  permissions: boolean;
  onOpen: (user: User, mode: AccountModalMode) => void;
  onProfile: () => void;
  selectedId?: string;
  onReset?: () => void;
  onActivity?: (user: User) => void;
}) {
  const density = useUserTableDensity(me.user.id);
  const layout = useTableColumns(definitions, {
    userId: me.user.id,
    tableId: "users",
    authorization: permissionsKey(me),
  });
  return (
    <div className="accounts-table-presentation" data-density={density.density}>
      <div className="accounts-table-tools">
        <label className="accounts-density">
          Densidad de filas
          <select
            value={density.density}
            onChange={(event) => density.change(event.target.value)}
          >
            <option value="comfortable">Cómoda</option>
            <option value="compact">Compacta</option>
          </select>
        </label>
        <ColumnVisibility layout={layout} label="Columnas de usuarios" />
      </div>
      <TableActionLegend
        items={[
          { icon: "eye", label: "Ver detalle", tone: "view" },
          { icon: "shield", label: "Permisos", tone: "manage" },
          ...(onActivity &&
          users.some((user) => canReadPersonActivity(me, user))
            ? [
                {
                  icon: "audit" as const,
                  label: "Actividad",
                  tone: "view" as const,
                },
              ]
            : []),
          { icon: "trash", label: "Eliminar", tone: "remove" },
          { icon: "user", label: "Mi perfil", tone: "view" },
        ]}
      />
      <div
        aria-busy={busy}
        className="table-scroll accounts-table-scroll"
        tabIndex={0}
        role="region"
        aria-label="Usuarios autorizados, con desplazamiento horizontal"
        onFocusCapture={(event) => {
          if (
            event.target !== event.currentTarget &&
            event.target instanceof HTMLElement
          )
            revealFocusedControl(event.target);
        }}
      >
        <table
          className="accounts-table responsive-table presentation-table"
          style={{ width: "100%", minWidth: layout.total }}
          role="table"
        >
          <caption>Usuarios autorizados</caption>
          <thead>
            <tr>
              {definitions.map((column) => (
                <TableColumnHeader
                  key={column.id}
                  column={column}
                  layout={layout}
                >
                  {column.id === "area_role" ? (
                    <span className="account-column-heading">
                      Área y rol <AccessHelp />
                    </span>
                  ) : (
                    column.label
                  )}
                </TableColumnHeader>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {users.map((user) => {
              const self = user.id === me.user.id;
              const blocked = !!responsibilities?.masters.some(
                (master) =>
                  master.responsibles?.some(
                    (person) => person.id === user.id,
                  ) ||
                  (!!master.kind && !master.responsibles),
              );
              const canDelete =
                !self &&
                !user.archived_at &&
                can(me, "accounts.deactivate", user.scope_id);
              const canPermissions =
                !self &&
                permissions &&
                [
                  "capabilities.read",
                  "capabilities.grant",
                  "capabilities.revoke",
                ].some((capability) =>
                  me.capabilities.some(
                    (grant) =>
                      grant.capability === capability &&
                      grant.scope_id === user.scope_id &&
                      grant.resource_id === null,
                  ),
                );
              return (
                <tr
                  key={user.id}
                  role="row"
                  aria-selected={selectedId === user.id || undefined}
                >
                  <td role="cell" data-label="Identidad">
                    <div className="account-table-identity">
                      <IdentityAvatar
                        userId={user.id}
                        name={user.display_name}
                        photoUrl={user.photo_url}
                        updatedAt={user.photo_updated_at}
                      />
                      <div>
                        <strong>{user.display_name}</strong>
                        <span>{user.email}</span>
                      </div>
                    </div>
                  </td>
                  <td
                    data-label="Área y rol"
                    hidden={!layout.visible("area_role")}
                  >
                    <UserAreaAssignments user={user} />
                  </td>
                  <td data-label="Estado" hidden={!layout.visible("status")}>
                    <UserStatusBadge status={user.status} />
                    {user.archived_at && (
                      <small className="account-archived-label">
                        Archivado
                      </small>
                    )}
                  </td>
                  <td
                    data-label="Responsable de"
                    hidden={!layout.visible("responsibility")}
                  >
                    <AccountResponsibilities
                      userId={user.id}
                      userName={user.display_name}
                      context={JSON.stringify([
                        me.user.id,
                        api.sessionGeneration(),
                        permissionsKey(me),
                        configurationKey(me),
                      ])}
                      catalog={responsibilities}
                    />
                  </td>
                  <td
                    data-label="Equipo y supervisor"
                    hidden={!layout.visible("supervisor")}
                  >
                    {layout.visible("supervisor") &&
                      (self ? (
                        <button className="secondary" onClick={onProfile}>
                          Ver mi perfil
                        </button>
                      ) : canConsultSupervisor(me, user.scope_id) ? (
                        <AccountSupervisorCell
                          id={user.id}
                          name={user.display_name}
                          context={JSON.stringify([
                            me.user.id,
                            permissionsKey(me),
                            configurationKey(me),
                          ])}
                        />
                      ) : (
                        <span className="muted">
                          La consulta de esta asignación requiere administración
                          del área.
                        </span>
                      ))}
                  </td>
                  <td data-label="Acciones">
                    <div className="account-row-actions">
                      <TableIconAction
                        icon="eye"
                        label={`Ver detalle de ${user.display_name}`}
                        tone="view"
                        onClick={() => onOpen(user, "view")}
                      />
                      {canPermissions && (
                        <TableIconAction
                          icon="shield"
                          label={`Permisos de ${user.display_name}`}
                          tone="manage"
                          onClick={() => onOpen(user, "permissions")}
                        />
                      )}
                      {self && configurationSection(me, "own_permissions") && (
                        <TableIconAction
                          icon="shield"
                          label="Ver mis permisos"
                          tone="manage"
                          to="/permissions"
                        />
                      )}
                      {onActivity && canReadPersonActivity(me, user) && (
                        <TableIconAction
                          icon="audit"
                          label={`Actividad de ${user.display_name}`}
                          tone="view"
                          onClick={() => onActivity(user)}
                        />
                      )}
                      {canDelete && (
                        <TableIconAction
                          icon="trash"
                          label={`Eliminar a ${user.display_name}`}
                          tone="remove"
                          disabled={blocked}
                          describedBy={
                            blocked ? `delete-reason-${user.id}` : undefined
                          }
                          onClick={() => onOpen(user, "archive")}
                        />
                      )}
                      {self && (
                        <TableIconAction
                          icon="user"
                          label="Mi perfil"
                          tone="view"
                          onClick={onProfile}
                        />
                      )}
                    </div>
                    {canDelete && blocked && (
                      <small
                        className="account-delete-reason"
                        id={`delete-reason-${user.id}`}
                      >
                        Resuelve primero sus responsabilidades de maestras.
                      </small>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!users.length && (
          <p>
            No encontramos usuarios con estos filtros.{" "}
            {onReset && (
              <button className="secondary" onClick={onReset}>
                Restablecer búsqueda
              </button>
            )}{" "}
            {can(me, "accounts.create") && (
              <span>
                También puedes preparar una invitación desde Invitar usuario.
              </span>
            )}
          </p>
        )}
      </div>
    </div>
  );
}
