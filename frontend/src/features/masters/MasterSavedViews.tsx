import { UiIcon } from "../../shared/ui/UiIcon";
import { useState } from "react";
import type { MasterGridController } from "./useMasterGridController";
import { readViews, writeViews, type SheetView } from "./sheetPreferences";
export function MasterSavedViews({ grid }: { grid: MasterGridController }) {
  const identity = grid.sheet.identity;
  if (!identity) return null;
  const key = JSON.stringify([
    identity.userId,
    identity.masterId,
    identity.schemaId,
    identity.authorization,
    identity.context,
    grid.fields.map((field) => [field.id, field.retired]),
  ]);
  return <SavedViewsPanel key={key} grid={grid} />;
}
function SavedViewsPanel({ grid }: { grid: MasterGridController }) {
  const { sheet, fields, filters, filtersDisabled, saving, uncertain } = grid;
  const identity = sheet.identity;
  const [initial] = useState(() => {
    let discarded = false;
    const views = identity
      ? readViews(identity, fields, () => {
          discarded = true;
        })
      : [];
    return {
      views,
      message: discarded
        ? "Se descartaron vistas incompatibles con la estructura o los permisos actuales."
        : "",
    };
  });
  const [views, setViews] = useState<SheetView[]>(initial.views);
  const [name, setName] = useState("");
  const [message, setMessage] = useState(initial.message);
  if (!identity) return null;
  const blocked = !!filtersDisabled || saving || uncertain;
  function persist(next: SheetView[]) {
    if (!identity) return;
    try {
      writeViews(identity, fields, next);
      setViews(next);
      setMessage("Vista guardada en este navegador para tu cuenta.");
    } catch {
      setMessage("No se pudo guardar la preferencia en este navegador.");
    }
  }
  return (
    <details className="master-saved-views">
      <summary>
        <UiIcon name="eye" />
        Vistas personales · {views.length}
      </summary>
      <p>
        Se guarda en este navegador para tu cuenta: filtros y diseño, sin filas
        ni celdas. Una vista no concede permisos; se descarta si resulta
        incompatible con tu estructura o acceso.
      </p>
      <label>
        Nombre de la vista
        <input
          value={name}
          maxLength={60}
          onChange={(event) => setName(event.target.value)}
          disabled={blocked}
        />
      </label>
      <button
        className="secondary"
        disabled={
          blocked ||
          !name.trim() ||
          (views.length >= 12 &&
            !views.some((item) => item.name === name.trim()))
        }
        onClick={() =>
          persist([
            ...views.filter((item) => item.name !== name.trim()),
            {
              name: name.trim(),
              layout: sheet.layout,
              filters,
              ...(grid.facets
                ? { valueFilters: grid.facets.filters, sort: grid.facets.sort }
                : {}),
            },
          ])
        }
      >
        <UiIcon name="check" />
        Guardar vista
      </button>
      <ul>
        {views.map((view) => (
          <li key={view.name}>
            <span>{view.name}</span>
            <button
              className="secondary"
              disabled={blocked}
              onClick={() => {
                if (blocked) return;
                grid.requestTransition(() => {
                  sheet.apply({
                    ...view.layout,
                    hidden: view.layout.hidden.filter(
                      (id) => !view.filters[id] && !view.valueFilters?.[id],
                    ),
                  });
                  if (grid.facets)
                    grid.facets.restore(
                      view.filters,
                      view.valueFilters ?? {},
                      view.sort,
                    );
                  else grid.applyFilters?.(view.filters);
                  setMessage(`Vista aplicada: ${view.name}.`);
                });
              }}
            >
              <UiIcon name="eye" />
              Aplicar vista {view.name}
            </button>
            <button
              className="secondary"
              disabled={blocked}
              onClick={() =>
                persist(views.filter((item) => item.name !== view.name))
              }
            >
              <UiIcon name="trash" />
              Eliminar vista {view.name}
            </button>
          </li>
        ))}
      </ul>
      <p role="status">{message}</p>
    </details>
  );
}
