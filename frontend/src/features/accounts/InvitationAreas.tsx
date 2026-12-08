import { useId } from "react";
import type { Me } from "../../shared/api/accessClient";
import { can } from "../../shared/access/permissions";
import type { components } from "../../contract";

export function invitationAreas(me: Me) {
  return (me.configuration?.contexts ?? [])
    .filter(
      (context) =>
        context.role === "administrator" &&
        can(me, "accounts.create", context.scope_id),
    )
    .filter(
      (context, index, all) =>
        all.findIndex((item) => item.area.id === context.area.id) === index,
    );
}

export function InvitationAreas({
  areas,
  selected,
  error,
  onChange,
}: {
  areas: { area: components["schemas"]["AccessArea"] }[];
  selected: string[];
  error: string;
  onChange: (ids: string[]) => void;
}) {
  const id = useId();
  return (
    <fieldset
      className="invitation-areas"
      aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
      aria-invalid={error ? true : undefined}
    >
      <legend>Áreas de acceso</legend>
      <p id={`${id}-hint`} className="muted">
        Selecciona una o más áreas. Se enviará una sola invitación.
      </p>
      <div className="invitation-area-options">
        {areas.map(({ area }) => (
          <label key={area.id}>
            <input
              type="checkbox"
              name="area_ids"
              value={area.id}
              checked={selected.includes(area.id)}
              onChange={(event) =>
                onChange(
                  event.target.checked
                    ? [...selected, area.id]
                    : selected.filter((value) => value !== area.id),
                )
              }
            />
            <span>
              <strong>{area.code}</strong>
              {area.name.trim().toLocaleLowerCase() !==
                area.code.trim().toLocaleLowerCase() && (
                <small>{area.name}</small>
              )}
            </span>
          </label>
        ))}
      </div>
      <p className="muted" role="status">
        {selected.length} de {areas.length} áreas seleccionadas
      </p>
      {error && (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
    </fieldset>
  );
}
