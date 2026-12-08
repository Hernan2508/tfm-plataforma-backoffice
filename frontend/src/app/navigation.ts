import { configurationCopy } from "../shared/access/configurationCopy";
import type { Me, Master } from "../shared/api/accessClient";
import type { IconName } from "../shared/ui/UiIcon";
import { configurationSection } from "../shared/access/configuration";

export const canSeeMasters = (me: Me) =>
  me.capabilities.some((grant) => grant.capability === "masters.read");

export function workspaceSections(me: Me, masters: Master[] = []) {
  const links = workspaceLinks(me).filter((item) => item.path !== "/");
  return [
    {
      id: "masters",
      label: "Maestras",
      path: "/masters",
      icon: "catalog" as IconName,
      status: canSeeMasters(me) ? "Disponible" : "Sin acceso",
      allowed: canSeeMasters(me),
      detail: "Maestras, fuentes y versiones por periodo según tus accesos.",
      links: canSeeMasters(me)
        ? masters
            .filter(
              (master) =>
                !!master.kind &&
                master.available_operations?.includes("masters.read"),
            )
            .map((master) => ({
              path: `/masters/${encodeURIComponent(master.id)}`,
              label: master.name,
              icon: (master.kind === "personal"
                ? "users"
                : master.kind === "matriz_unica"
                  ? "matrix"
                  : "layers") as IconName,
              detail: "Versiones de la maestra",
            }))
        : [],
    },
    {
      id: "workloads",
      label: "Cargas de trabajo",
      path: "/workloads/pretemporal",
      icon: "flow" as IconName,
      status: "Disponible",
      allowed: true,
      detail: "Tus cargas de PSI, registros recepcionados y pendientes.",
      links: [
        {
          path: "/workloads/pretemporal",
          label: "Pretemporal",
          icon: "upload" as IconName,
          detail: "Carga y consulta de ZIP de PSI",
        },
        {
          path: "/workloads/reports",
          label: "Cargas de Trabajo",
          icon: "layers" as IconName,
          detail: "Archivos de recepcionados COM agrupados por back.",
        },
      ],
    },
    {
      id: "etl",
      label: "ETL",
      path: "/etl",
      icon: "flow" as IconName,
      status: "Próximamente",
      allowed: true,
      detail: "Integración de información y preparación de cargas.",
      links: [
        {
          path: "/etl",
          label: "Integración de datos",
          icon: "flow" as IconName,
          detail: "Próximamente",
        },
      ],
    },
    {
      id: "reports",
      label: "Reportería",
      path: "/reports",
      icon: "chart" as IconName,
      status: "Próximamente",
      allowed: true,
      detail: "Consulta y generación de reportes.",
      links: [
        {
          path: "/reports",
          label: "Reportes",
          icon: "chart" as IconName,
          detail: "Próximamente",
        },
      ],
    },
    {
      id: "configuration",
      label: "Configuración",
      path: "/configuration",
      icon: "settings" as IconName,
      status: "Disponible",
      allowed: true,
      detail: "Tu perfil, usuarios, permisos y actividad según tus accesos.",
      links: links.filter((item) => item.path !== "/masters"),
    },
  ];
}

export function workspaceLinks(me: Me) {
  const links: {
    path: string;
    label: string;
    detail: string;
    icon: IconName;
    show: boolean;
  }[] = [
    {
      path: "/",
      label: "Inicio",
      detail: "Tu espacio de trabajo",
      icon: "home",
      show: true,
    },
    {
      path: "/profile",
      label: "Mi perfil",
      detail: "Consulta y actualiza tus datos y fotografía.",
      icon: "user",
      show: configurationSection(me, "profile"),
    },
    {
      path: "/security",
      label: "Seguridad",
      detail: "Protege tu contraseña y controla tus sesiones.",
      icon: "lock",
      show: configurationSection(me, "security"),
    },
    {
      path: "/permissions",
      label: "Permisos",
      detail: "Consulta tus propios permisos por módulo y recurso.",
      icon: "shield",
      show: configurationSection(me, "own_permissions"),
    },
    {
      path: "/users",
      label: configurationCopy.users.title,
      detail: configurationCopy.users.detail,
      icon: "users",
      show: configurationSection(me, "users"),
    },
    {
      path: "/masters",
      label: "Maestras",
      detail: "Consulta las maestras disponibles para tu cuenta.",
      icon: "catalog",
      show: me.capabilities.some((g) => g.capability.startsWith("masters.")),
    },
    {
      path: "/audit",
      label: configurationCopy.activity.title,
      detail: configurationCopy.activity.detail,
      icon: "audit",
      show: configurationSection(me, "activity"),
    },
  ];
  return links.filter((link) => link.show);
}
