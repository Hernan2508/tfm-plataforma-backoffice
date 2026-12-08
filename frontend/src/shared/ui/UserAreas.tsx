import type { User } from "../api/accessClient";
import "./UserAreas.css";
type Membership = NonNullable<User["area_memberships"]>[number];
const roleLabels: Record<Exclude<Membership["role"], null>, string> = {
  viewer: "Visor",
  operator: "Operador",
  supervisor: "Supervisor",
  administrator: "Administrador",
};
export function membershipRoleLabel(role: Membership["role"]) {
  return role === null ? "Sin rol asignado" : roleLabels[role];
}
export function UserAreaSummary({
  user,
}: {
  user: Pick<User, "area_memberships">;
}) {
  const memberships = user.area_memberships ?? [];
  if (!memberships.length)
    return <p className="user-area-empty">Sin área asignada</p>;
  return (
    <ul className="user-area-summary" aria-label="Área y rol">
      {memberships.map((membership) => (
        <li key={membership.area.id}>
          <span>{membership.area.name}</span>
          <small>{membershipRoleLabel(membership.role)}</small>
        </li>
      ))}
    </ul>
  );
}
export function UserAreaAssignments({
  user,
}: {
  user: Pick<User, "area_memberships">;
}) {
  const memberships = user.area_memberships ?? [];
  if (!memberships.length)
    return <span className="muted">Sin área asignada</span>;
  return (
    <ul className="account-area-assignments" aria-label="Áreas y roles">
      {memberships.map((membership) => (
        <li key={membership.area.id}>
          <span className="account-area-tag" title={membership.area.name}>
            {membership.area.code || membership.area.name}
          </span>
          <span aria-hidden="true">·</span>
          <span>{membershipRoleLabel(membership.role)}</span>
        </li>
      ))}
    </ul>
  );
}
export function UserMembershipColumn({
  user,
  field,
}: {
  user: Pick<User, "area_memberships">;
  field: "area" | "role";
}) {
  const memberships = user.area_memberships ?? [];
  if (!memberships.length)
    return (
      <span className="muted">
        {field === "area" ? "Sin área asignada" : "—"}
      </span>
    );
  return (
    <ul className="user-membership-column">
      {memberships.map((membership) => (
        <li key={membership.area.id}>
          {field === "area" ? (
            membership.area.name
          ) : (
            <>
              <span
                className={
                  memberships.length > 1
                    ? "membership-area-label"
                    : "membership-area-context"
                }
              >
                {membership.area.name}:{" "}
              </span>
              {membershipRoleLabel(membership.role)}
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
