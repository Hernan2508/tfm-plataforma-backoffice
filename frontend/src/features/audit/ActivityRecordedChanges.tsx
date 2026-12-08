import type { AuditEvent } from "../../shared/api/accessClient";
import { labels, statusLabel } from "../../shared/access/permissions";
import { membershipRoleLabel } from "../../shared/ui/UserAreas";
const fields: Record<string, string> = {
  status: "Estado",
  role: "Rol",
  area_id: "Referencia de área",
  supervisor_id: "Referencia de supervisor",
  capability: "Acción autorizada",
  resource_id: "Referencia de maestra",
  delegable: "Delegable",
  access_revision: "Revisión de acceso",
  membership_id: "Referencia de membresía",
};
function recorded(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function display(value: unknown, field: string) {
  if (value === undefined) return "No registrado";
  if (value === null) return "Sin valor";
  if (typeof value === "boolean") return value ? "Sí" : "No";
  if (typeof value === "string") {
    if (field === "status" && Object.hasOwn(statusLabel, value))
      return statusLabel[value as keyof typeof statusLabel];
    if (field === "capability" && Object.hasOwn(labels, value))
      return labels[value as keyof typeof labels];
    if (
      field === "role" &&
      ["viewer", "operator", "supervisor", "administrator"].includes(value)
    )
      return membershipRoleLabel(
        value as Parameters<typeof membershipRoleLabel>[0],
      );
  }
  if (
    (typeof value === "string" && value.length <= 500) ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return String(value);
  return "No disponible en esta vista";
}
export function ActivityRecordedChanges({ event }: { event: AuditEvent }) {
  const before = recorded(event.details.before);
  const after = recorded(event.details.after);
  const keys = Object.keys(fields).filter(
    (key) => Object.hasOwn(before, key) || Object.hasOwn(after, key),
  );
  return (
    <section className="activity-recorded-changes">
      <h3>Antes y después registrados</h3>
      <p>
        Se muestran únicamente campos de acceso incluidos expresamente en el
        evento; no se reconstruyen valores históricos ni se completan con el
        estado actual.
      </p>
      {keys.length ? (
        <dl>
          {keys.map((key) => (
            <div key={key}>
              <dt>{fields[key]}</dt>
              <dd>Antes: {display(before[key], key)}</dd>
              <dd>Después: {display(after[key], key)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p>No registrado</p>
      )}
    </section>
  );
}
