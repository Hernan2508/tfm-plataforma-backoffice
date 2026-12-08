import { Breadcrumbs } from "../../shared/ui/Breadcrumbs";
import { documentPeriodLabel } from "./periods";
export function MasterBreadcrumbs({
  masterId,
  name,
  period,
  view,
  compact = false,
}: {
  masterId: string;
  name?: string;
  period?: string;
  view?: string;
  compact?: boolean;
}) {
  return (
    <Breadcrumbs
      label="Ruta de Maestras"
      items={
        compact
          ? [
              { label: "Inicio", path: "/" },
              { label: "Maestras", path: "/masters" },
              { label: view ?? "Consulta" },
            ]
          : [
              { label: "Inicio", path: "/" },
              { label: "Maestras", path: "/masters" },
              {
                label: name ?? "Maestra",
                path: view ? `/masters/${masterId}` : undefined,
              },
              ...(view
                ? [
                    {
                      label: `${period ? `${documentPeriodLabel(period)} · ` : ""}${view}`,
                    },
                  ]
                : []),
            ]
      }
    />
  );
}
