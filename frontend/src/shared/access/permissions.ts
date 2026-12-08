import type { Me, Capability } from "../api/accessClient";
export const labels: Record<Capability, string> = {
  "accounts.read": "Consultar usuarios",
  "accounts.create": "Invitar usuarios",
  "accounts.update": "Editar nombres de usuarios",
  "accounts.deactivate": "Desactivar usuarios",
  "accounts.reactivate": "Reactivar usuarios",
  "accounts.sessions.revoke": "Cerrar sesiones",
  "capabilities.read": "Consultar permisos",
  "capabilities.grant": "Asignar permisos",
  "capabilities.revoke": "Retirar permisos",
  "audit.read": "Consultar actividad",
  "masters.read": "Lectura de maestra",
  "masters.edit": "Edición de maestra",
  "masters.import": "Importación de maestra",
  "masters.structure": "Estructura de maestra",
  "masters.publish": "Publicación de maestra",
  "masters.export": "Exportación de maestra",
  "masters.delegate": "Cambiar responsable de maestra",
};
export const statusLabel = {
  pending: "Pendiente",
  active: "Activa",
  inactive: "Inactiva",
};
export const capabilityDescriptions: Record<Capability, string> = {
  "accounts.read": "Permite consultar los usuarios del área seleccionada.",
  "accounts.create":
    "Permite invitar personas y crear su acceso en el área seleccionada.",
  "accounts.update":
    "Permite editar el nombre visible de otros usuarios autorizados.",
  "accounts.deactivate":
    "Permite desactivar el acceso de otros usuarios, conservando el historial.",
  "accounts.reactivate":
    "Permite reactivar usuarios mediante una nueva invitación.",
  "accounts.sessions.revoke":
    "Permite cerrar las sesiones de otros usuarios autorizados.",
  "capabilities.read":
    "Permite consultar los permisos asignados dentro del área.",
  "capabilities.grant":
    "Permite asignar permisos del conjunto autorizado. No incluye consultar el directorio de Usuarios.",
  "capabilities.revoke":
    "Permite retirar permisos que estén dentro del conjunto autorizado.",
  "audit.read": "Permite consultar la actividad y los cambios del área.",
  "masters.read":
    "Autoriza la lectura de una maestra cuando su gestión esté disponible.",
  "masters.edit":
    "Autoriza la edición de registros de una maestra cuando su gestión esté disponible.",
  "masters.import":
    "Autoriza la importación de registros de una maestra cuando su gestión esté disponible.",
  "masters.structure":
    "Autoriza cambios de estructura de una maestra cuando su gestión esté disponible.",
  "masters.publish":
    "Autoriza publicar una versión de una maestra después de sus validaciones.",
  "masters.export":
    "Autoriza exportar una maestra cuando su gestión esté disponible.",
  "masters.delegate":
    "Permite designar o cambiar al responsable de una maestra. Asignar o retirar permisos requiere la facultad correspondiente.",
};

export function scopeLabel(id: string, me: Me) {
  const area = me.configuration?.contexts?.find(
    (context) => context.scope_id === id,
  )?.area;
  return area?.code.trim() || area?.name.trim() || "Área sin identificar";
}

export function scopes(me: Me, capability: Capability) {
  return [
    ...new Set(
      me.capabilities
        .filter((g) => g.capability === capability && !g.resource_id)
        .map((g) => g.scope_id),
    ),
  ];
}

export function permissionsKey(me: Me) {
  return JSON.stringify(me.capabilities);
}

export function can(
  me: Me,
  capability: Capability,
  scope?: string,
  resource: string | null = null,
) {
  return me.capabilities.some(
    (g) =>
      g.capability === capability &&
      (!scope || g.scope_id === scope) &&
      g.resource_id === resource,
  );
}
