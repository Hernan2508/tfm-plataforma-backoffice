import type { RefObject } from "react";
import type { Me } from "../../shared/api/accessClient";
import { scopeLabel } from "../../shared/access/permissions";
import { UiIcon } from "../../shared/ui/UiIcon";
import type { ActivityFilters } from "./model";
import { actionLabel, outcomeLabel } from "./activityLabels";
import { recentPeriod } from "./activityQueries";
export function ActivityFilterChips({
  me,
  filters,
  onApply,
  resetRef,
}: {
  me: Me;
  filters: ActivityFilters;
  onApply: (filters: ActivityFilters) => void;
  resetRef: RefObject<HTMLButtonElement | null>;
}) {
  const defaults = recentPeriod(7);
  const chips: { id: string; label: string; remove: () => ActivityFilters }[] =
    [];
  if (filters.scope_id)
    chips.push({
      id: "scope",
      label: `Área: ${scopeLabel(filters.scope_id, me)}`,
      remove: () => ({ ...filters, scope_id: "" }),
    });
  if (filters.search)
    chips.push({
      id: "search",
      label: `Nombre: ${filters.search}`,
      remove: () => ({ ...filters, search: "" }),
    });
  if (filters.user_id)
    chips.push({
      id: "person",
      label: "Persona seleccionada",
      remove: () => ({ ...filters, user_id: "" }),
    });
  if (filters.action)
    chips.push({
      id: "action",
      label: `Acción: ${actionLabel(filters.action)}`,
      remove: () => ({ ...filters, action: "" }),
    });
  if (filters.outcome)
    chips.push({
      id: "outcome",
      label: `Resultado: ${outcomeLabel(filters.outcome)}`,
      remove: () => ({ ...filters, outcome: "" }),
    });
  if (filters.from !== defaults.from || filters.to !== defaults.to)
    chips.push({
      id: "period",
      label: `Periodo: ${filters.from} a ${filters.to}`,
      remove: () => ({ ...filters, ...defaults }),
    });
  return (
    <div
      className="activity-filter-chips"
      role="group"
      aria-label="Filtros aplicados"
    >
      {chips.map((chip) => (
        <button
          key={chip.id}
          className="secondary activity-filter-chip"
          type="button"
          aria-label={`Quitar filtro ${chip.label}`}
          onClick={() => {
            resetRef.current?.focus();
            onApply(chip.remove());
          }}
        >
          {chip.label}
          <UiIcon name="close" />
        </button>
      ))}
      <button
        ref={resetRef}
        type="button"
        className="secondary"
        onClick={() =>
          onApply({
            scope_id: "",
            user_id: "",
            search: "",
            action: "",
            outcome: "",
            ...defaults,
          })
        }
      >
        Restablecer filtros
      </button>
    </div>
  );
}
