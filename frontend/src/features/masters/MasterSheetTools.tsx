import { UiIcon } from "../../shared/ui/UiIcon";
import type { MasterGridController } from "./useMasterGridController";
import { MasterSavedViews } from "./MasterSavedViews";
import type { MouseEvent } from "react";
export function MasterSheetTools({
  grid,
  expanded,
  onExpand,
  showExpand = true,
}: {
  grid: MasterGridController;
  expanded: boolean;
  showExpand?: boolean;
  onExpand: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const { sheet, active, saving, uncertain, edit } = grid;
  return (
    <div className="master-sheet-preferences">
      <div className="master-sheet-preference-bar">
        {showExpand && (
          <button className="secondary" onClick={onExpand}>
            <UiIcon name={expanded ? "sidebarCollapse" : "sidebarExpand"} />
            {expanded ? "Salir de hoja ampliada" : "Ampliar hoja"}
          </button>
        )}
        <label>
          Densidad
          <select
            value={sheet.layout.density}
            disabled={saving || uncertain}
            onChange={(event) =>
              sheet.update({
                density:
                  event.target.value === "compact" ? "compact" : "comfortable",
              })
            }
          >
            <option value="comfortable">Cómoda</option>
            <option value="compact">Compacta</option>
          </select>
        </label>
        <details>
          <summary>
            <UiIcon name="settings" />
            Orden y columnas fijas
          </summary>
          <p>
            Fijar mantiene visible una columna al desplazar la hoja; no cambia
            claves ni datos.
          </p>
          <ol>
            {sheet.layout.order.map((id, index) => {
              const field = active.find((item) => item.id === id);
              if (!field) return null;
              const blocked = !!edit || saving || uncertain;
              return (
                <li key={id}>
                  <span>{field.label}</span>
                  <label>
                    <input
                      type="checkbox"
                      checked={sheet.layout.pinned.includes(id)}
                      disabled={blocked}
                      onChange={(event) =>
                        sheet.update({
                          pinned: event.target.checked
                            ? [...sheet.layout.pinned, id]
                            : sheet.layout.pinned.filter((item) => item !== id),
                        })
                      }
                    />
                    Fijar {field.label}
                  </label>
                  <button
                    className="secondary"
                    disabled={blocked || index === 0}
                    aria-label={`Mover ${field.label} antes`}
                    onClick={() => {
                      const next = [...sheet.layout.order];
                      [next[index - 1], next[index]] = [
                        next[index],
                        next[index - 1],
                      ];
                      sheet.update({ order: next });
                    }}
                  >
                    <span className="master-move-before">
                      <UiIcon name="arrow" />
                    </span>
                  </button>
                  <button
                    className="secondary"
                    disabled={
                      blocked || index === sheet.layout.order.length - 1
                    }
                    aria-label={`Mover ${field.label} después`}
                    onClick={() => {
                      const next = [...sheet.layout.order];
                      [next[index], next[index + 1]] = [
                        next[index + 1],
                        next[index],
                      ];
                      sheet.update({ order: next });
                    }}
                  >
                    <span className="master-move-after">
                      <UiIcon name="arrow" />
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </details>
      </div>
      <p className="master-pin-status" role="status">
        {sheet.layout.pinned.length > grid.pins.length
          ? `Por el ancho disponible se fijan ${grid.pins.length} de ${sheet.layout.pinned.length} columnas; tus preferencias se conservan.`
          : ""}
      </p>
      <MasterSavedViews grid={grid} />
    </div>
  );
}
