import type { Me } from "../../shared/api/accessClient";
import { scopes } from "../../shared/access/permissions";
import { configurationCopy } from "../../shared/access/configurationCopy";
import { Form, Field, Select } from "../../shared/ui/forms";
import { ScopeOptions } from "../../shared/ui/feedback";
import type { ActivityFilters as Filters, ActivitySummary } from "./model";
import { actionLabel, outcomeLabel } from "./activityLabels";
import { recentPeriod, explicitPeriod } from "./activityQueries";
import { FilterPanel } from "../../shared/ui/FilterPanel";
export function ActivityFilters({
  me,
  value,
  setValue,
  onApply,
  summary,
}: {
  me: Me;
  value: Filters;
  setValue: (value: Filters) => void;
  onApply: (value: Filters) => void;
  summary?: ActivitySummary;
}) {
  const update = (field: keyof Filters, content: string) =>
    setValue({ ...value, [field]: content });
  const options = (field: "action" | "outcome") => [
    ...new Set([
      ...((field === "action"
        ? summary?.by_action.map((row) => row.action)
        : summary?.by_outcome.map((row) => row.outcome)) ?? []),
      ...(value[field] ? [value[field]] : []),
    ]),
  ];
  return (
    <FilterPanel label="Filtros de actividad">
      <section className="activity-filters">
        <p className="muted">
          Filtra los accesos y cambios dentro de las áreas que puedes consultar.
        </p>
        <div className="period-shortcuts">
          <button
            className="secondary"
            type="button"
            onClick={() => {
              const next = { ...value, ...recentPeriod(7) };
              setValue(next);
              onApply(next);
            }}
          >
            Últimos 7 días
          </button>
          <button
            className="secondary"
            type="button"
            onClick={() => {
              const next = { ...value, ...recentPeriod(30) };
              setValue(next);
              onApply(next);
            }}
          >
            Últimos 30 días
          </button>
        </div>
        <Form
          text="Aplicar filtros"
          success={false}
          reset={false}
          validate={() => {
            try {
              explicitPeriod(value.from, value.to);
            } catch (error) {
              return {
                message: (error as Error).message,
                fields: {
                  from: ["Revisa el periodo."],
                  to: ["Revisa el periodo."],
                },
              };
            }
          }}
          submit={async () => onApply(value)}
        >
          <div className="filters">
            <Field
              name="search"
              label="Buscar persona por nombre"
              type="search"
              required={false}
              maxLength={150}
              value={value.search}
              onChange={(text) => update("search", text)}
              hint="Busca también personas que no aparecen en el resumen."
            />
            <Select
              name="user_id"
              label="Persona del resumen"
              required={false}
              value={value.user_id}
              onChange={(text) => update("user_id", text)}
            >
              <option value="">Todas las personas</option>
              {value.user_id &&
                !summary?.by_actor.some(
                  (actor) => actor.actor_id === value.user_id,
                ) && (
                  <option value={value.user_id}>Persona seleccionada</option>
                )}
              {summary?.by_actor
                .filter((actor) => actor.actor_id)
                .map((actor) => (
                  <option key={actor.actor_id} value={actor.actor_id ?? ""}>
                    {actor.actor_display_name ?? "Persona no consultable"}
                  </option>
                ))}
            </Select>
            <Select
              name="scope_id"
              label={configurationCopy.area}
              value={value.scope_id}
              required={false}
              onChange={(text) => update("scope_id", text)}
            >
              <option value="">Todas mis áreas de acceso</option>
              <ScopeOptions ids={scopes(me, "audit.read")} me={me} />
            </Select>
          </div>
          <div className="filters">
            <Select
              name="action"
              label="Acción"
              required={false}
              value={value.action}
              onChange={(text) => update("action", text)}
            >
              <option value="">Todas las acciones</option>
              {options("action").map((action) => (
                <option key={action} value={action}>
                  {actionLabel(action)}
                </option>
              ))}
            </Select>
            <Select
              name="outcome"
              label="Resultado"
              required={false}
              value={value.outcome}
              onChange={(text) => update("outcome", text)}
            >
              <option value="">Todos los resultados</option>
              {options("outcome").map((outcome) => (
                <option key={outcome} value={outcome}>
                  {outcomeLabel(outcome)}
                </option>
              ))}
            </Select>
          </div>
          <div className="filters">
            <Field
              name="from"
              label="Desde"
              type="date"
              value={value.from}
              onChange={(text) => update("from", text)}
            />
            <Field
              name="to"
              label="Hasta (incluido)"
              type="date"
              value={value.to}
              onChange={(text) => update("to", text)}
              hint="Fechas de Perú. Máximo 31 días."
            />
          </div>
        </Form>
        {summary?.actors_truncated && (
          <p className="muted">
            El resumen muestra hasta 10 personas. Usa la búsqueda por nombre
            para encontrar otras.
          </p>
        )}
      </section>
    </FilterPanel>
  );
}
