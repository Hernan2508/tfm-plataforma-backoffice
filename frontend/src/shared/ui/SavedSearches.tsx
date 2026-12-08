import { useState } from "react";
import { UiIcon } from "./UiIcon";
import "./TablePresentation.css";
type Criteria = Record<string, string>;
type Saved<T> = { name: string; criteria: T };
const stamp = (text: string) => {
  let value = 2166136261;
  for (const char of text)
    value = Math.imul(value ^ char.charCodeAt(0), 16777619);
  return (value >>> 0).toString(16);
};
export function SavedSearches<T extends Criteria>(props: {
  userId: string;
  feature: string;
  authorization: string;
  current: T;
  sanitize: (raw: unknown) => T | null;
  onApply: (criteria: T) => void;
  disabled?: boolean;
  ready?: boolean;
}) {
  return props.ready === false ? (
    <p role="status">Preparando búsquedas guardadas…</p>
  ) : (
    <SavedSearchPanel
      key={`${props.userId}:${props.feature}:${props.authorization}`}
      {...props}
    />
  );
}
function SavedSearchPanel<T extends Criteria>({
  userId,
  feature,
  authorization,
  current,
  sanitize,
  onApply,
  disabled = false,
}: {
  userId: string;
  feature: string;
  authorization: string;
  current: T;
  sanitize: (raw: unknown) => T | null;
  onApply: (criteria: T) => void;
  disabled?: boolean;
}) {
  const key = `bigic.searches.v1:${encodeURIComponent(userId)}:${feature}`;
  const signature = stamp(authorization);
  function valid(raw: unknown) {
    const value = sanitize(raw);
    if (
      !value ||
      Object.keys(value).length > 15 ||
      Object.values(value).some(
        (text) => typeof text !== "string" || text.length > 256,
      ) ||
      new TextEncoder().encode(JSON.stringify(value)).length > 4096
    )
      return null;
    return value;
  }
  const [initial] = useState(() => {
    let discarded = false;
    let views: Saved<T>[] = [];
    try {
      const stored = localStorage.getItem(key) ?? "null";
      if (stored.length > 32768) throw new Error("size");
      const raw: unknown = JSON.parse(stored);
      if (raw && typeof raw === "object") {
        const value = raw as { signature?: unknown; views?: unknown };
        if (value.signature !== signature || !Array.isArray(value.views)) {
          discarded = true;
          localStorage.removeItem(key);
        } else
          views = value.views.slice(0, 5).flatMap((item): Saved<T>[] => {
            if (!item || typeof item !== "object") return [];
            const entry = item as { name?: unknown; criteria?: unknown };
            const criteria = valid(entry.criteria);
            if (
              typeof entry.name !== "string" ||
              !entry.name.trim() ||
              entry.name.length > 50 ||
              !criteria
            ) {
              discarded = true;
              return [];
            }
            return [{ name: entry.name, criteria }];
          });
      }
    } catch {
      discarded = true;
      try {
        localStorage.removeItem(key);
      } catch {
        /* Storage may be unavailable. */
      }
    }
    return {
      views,
      message: discarded
        ? "Se descartaron búsquedas inválidas o incompatibles con tus accesos actuales."
        : "",
    };
  });
  const [views, setViews] = useState(initial.views);
  const [name, setName] = useState("");
  const [message, setMessage] = useState(initial.message);
  function store(next: Saved<T>[]) {
    try {
      localStorage.setItem(key, JSON.stringify({ signature, views: next }));
      setViews(next);
      setMessage("Búsquedas actualizadas en este navegador para tu cuenta.");
    } catch {
      setMessage("El navegador no permitió guardar la búsqueda.");
    }
  }
  return (
    <details className="saved-searches">
      <summary>
        <UiIcon name="search" />
        Búsquedas guardadas · {views.length}/5
      </summary>
      <p>
        Se guardan los criterios aplicados que eliges en este navegador para tu
        cuenta; pueden incluir el nombre o correo que escribas. No se guardan
        resultados, fotos ni credenciales.
      </p>
      <label>
        Nombre de búsqueda
        <input
          maxLength={50}
          value={name}
          disabled={disabled}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <button
        className="secondary"
        disabled={
          disabled ||
          !name.trim() ||
          (views.length >= 5 &&
            !views.some((view) => view.name === name.trim()))
        }
        onClick={() => {
          const criteria = valid(current);
          if (
            !criteria ||
            new TextEncoder().encode(JSON.stringify(criteria)).length > 4096
          ) {
            setMessage(
              "Los criterios no son compatibles con tus accesos actuales o superan el límite.",
            );
            return;
          }
          store([
            ...views.filter((view) => view.name !== name.trim()),
            { name: name.trim(), criteria },
          ]);
        }}
      >
        Guardar búsqueda
      </button>
      <ul>
        {views.map((view) => (
          <li key={view.name}>
            <span>{view.name}</span>
            <button
              className="secondary"
              disabled={disabled}
              onClick={() => {
                const criteria = valid(view.criteria);
                if (!criteria) {
                  setMessage(
                    "No se puede restaurar esta búsqueda con las áreas, personas o permisos actuales.",
                  );
                  return;
                }
                try {
                  onApply(criteria);
                  setMessage(`Búsqueda aplicada: ${view.name}.`);
                } catch {
                  setMessage(
                    "No se pudo recuperar la búsqueda. Revisa el intervalo y los criterios actuales.",
                  );
                }
              }}
            >
              Recuperar {view.name}
            </button>
            <button
              className="secondary"
              onClick={() =>
                store(views.filter((item) => item.name !== view.name))
              }
            >
              Borrar {view.name}
            </button>
          </li>
        ))}
      </ul>
      <p role="status">{message}</p>
    </details>
  );
}
