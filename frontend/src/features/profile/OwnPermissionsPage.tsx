import { useAuthenticatedSession } from "../auth/public";
import { PageHeading } from "../../shared/ui/feedback";
import { membershipRoleLabel } from "../../shared/ui/UserAreas";
import { SectionHeading } from "../../shared/ui/SectionHeading";
import { ProfileAccess } from "./ProfileAccess";
import "./profile.css";
export function OwnPermissionsPage() {
  const { me } = useAuthenticatedSession();
  return (
    <div className="profile-page">
      <PageHeading
        title="Mis permisos y accesos"
        detail="Consulta qué puedes hacer y dónde se aplica cada autorización. Esta vista es de solo lectura."
      />
      <section className="card">
        <SectionHeading icon="users" title="Mi área y rol" />
        {!me.configuration?.contexts.length && (
          <p className="muted">Sin área asignada</p>
        )}
        <ul
          className="profile-permission-memberships"
          aria-label="Mis áreas y roles"
        >
          {me.configuration?.contexts.map((context) => (
            <li key={context.area.id} title={context.area.name}>
              {context.area.code} · {membershipRoleLabel(context.role)}
            </li>
          ))}
        </ul>
        <p className="muted">
          Tu rol delimita las opciones disponibles. Cada acción necesita una
          autorización para el área, el grupo asignado o una maestra concreta.
          Tener un rol no habilita por sí solo todas las acciones.
        </p>
      </section>
      <ProfileAccess me={me} />
    </div>
  );
}
