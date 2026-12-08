import type { MasterGridController } from "./useMasterGridController";
import { valueSelectionSummary } from "./MasterValueFilter";
import { UiIcon } from "../../shared/ui/UiIcon";
export function MasterQueryChips({ grid }: { grid: MasterGridController }) {
  const facets = grid.facets;
  const values = facets?.filters ?? {};
  const blocked = grid.filtersDisabled || grid.saving || grid.uncertain;
  if (
    !Object.keys(grid.filters).length &&
    !Object.keys(values).length &&
    !facets?.sort
  )
    return null;
  const name = (id: string) =>
    grid.fields.find((field) => field.id === id)?.label ?? "Columna";
  return (
    <div className="master-query-chips" aria-label="Filtros y orden aplicados">
      {Object.entries(grid.filters).map(([id, text]) => (
        <button
          key={id}
          type="button"
          className="secondary"
          disabled={blocked}
          aria-label={`Quitar filtro ${name(id)}`}
          onClick={() => {
            const next = { ...grid.filters };
            delete next[id];
            grid.onFilterChange?.(next);
          }}
        >
          {name(id)}: contiene «{text}»<UiIcon name="close" />
        </button>
      ))}
      {Object.entries(values).map(([id, selection]) => (
        <button
          key={id}
          type="button"
          className="secondary"
          disabled={blocked}
          aria-label={`Quitar filtro ${name(id)}`}
          onClick={() => facets?.onApply(id, undefined)}
        >
          {name(id)}: {valueSelectionSummary(selection)}
          <UiIcon name="close" />
        </button>
      ))}
      {facets?.sort && (
        <button
          type="button"
          className="secondary"
          disabled={blocked}
          aria-label="Quitar orden"
          onClick={() => facets.onSort(undefined)}
        >
          {name(facets.sort.field_id)}:{" "}
          {facets.sort.direction === "asc" ? "A–Z" : "Z–A"}
          <UiIcon name="close" />
        </button>
      )}
      <button
        type="button"
        className="secondary"
        disabled={blocked}
        onClick={() => (facets ? facets.onClear() : grid.onFilterChange?.({}))}
      >
        <UiIcon name="close" />
        Limpiar filtros
      </button>
    </div>
  );
}
