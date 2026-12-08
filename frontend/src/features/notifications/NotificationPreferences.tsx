import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { components } from "../../contract";
import { api, ApiError, errorOf } from "../../shared/api/accessClient";
import { useLoad } from "../../shared/hooks/useLoad";
import { UiIcon } from "../../shared/ui/UiIcon";
import { notificationsApi } from "./api";
import { ActionBar } from "../../shared/ui/ActionBar";
type Values = components["schemas"]["NotificationPreferenceValues"];
type Preferences = components["schemas"]["NotificationPreferences"];
type State = {
  scope: string;
  grouped: boolean;
  values?: Values;
  dirty: boolean;
  busy: boolean;
  error: string;
  message: string;
  load: () => void;
  change: (name: keyof Values, value: boolean) => void;
  reduceInformational: () => void;
  save: () => Promise<void>;
  discard: () => void;
};
const Context = createContext<State | null>(null);
export function useNotificationPreferences() {
  const value = useContext(Context);
  if (!value) throw new Error("NotificationPreferencesProvider requerido");
  return value;
}
export function NotificationPreferencesProvider({
  children,
  active,
  contextKey,
  onSaved,
}: {
  children: ReactNode;
  active: boolean;
  contextKey: string;
  onSaved: () => Promise<void>;
}) {
  const generation = api.sessionGeneration();
  const scope = JSON.stringify([contextKey, active, generation]);
  const current = useRef(scope);
  const cancellation = useRef(new AbortController());
  const lock = useRef(false);
  const [enabled, setEnabled] = useState(false);
  const loaded = useLoad(
    JSON.stringify(["notification-preferences", scope, enabled]),
    (signal) =>
      active && enabled
        ? notificationsApi.preferences(signal)
        : Promise.resolve(undefined),
  );
  const [saved, setSaved] = useState<{ scope: string; data: Preferences }>();
  const [draft, setDraft] = useState<{
    scope: string;
    revision: number;
    values: Values;
  }>();
  const [feedback, setFeedback] = useState<{
    scope: string;
    error: string;
    message: string;
    busy: boolean;
  }>();
  useEffect(() => {
    if (loaded.denied || loaded.status === 404) {
      setSaved(undefined);
      setDraft(undefined);
    }
  }, [loaded.denied, loaded.status]);
  useLayoutEffect(() => {
    current.current = scope;
    cancellation.current = new AbortController();
    lock.current = false;
    return () => {
      current.current = "";
      cancellation.current.abort();
    };
  }, [scope]);
  const data = loaded.denied
    ? undefined
    : saved?.scope === scope &&
        (!loaded.data || saved.data.revision >= loaded.data.revision)
      ? saved.data
      : loaded.data;
  const live = () =>
    current.current === scope &&
    generation === api.sessionGeneration() &&
    active;
  const values = data
    ? draft?.scope === scope
      ? draft.values
      : data.preferences
    : undefined;
  const dirty =
    !!data &&
    !!values &&
    (Object.keys(labels) as (keyof Values)[]).some(
      (name) => values[name] !== data.preferences[name],
    );
  const busy =
    !!(enabled && loaded.busy) ||
    !!(feedback?.scope === scope && feedback.busy);
  async function save() {
    if (!live() || !data || !values || !dirty || busy || lock.current) return;
    lock.current = true;
    setFeedback({ scope, error: "", message: "", busy: true });
    try {
      const result = await notificationsApi.savePreferences(
        {
          expected_revision:
            draft?.scope === scope ? draft.revision : data.revision,
          preferences: {
            profile_updates: values.profile_updates,
            invitations: values.invitations,
            master_publications: values.master_publications,
            grouping: values.grouping,
          },
        },
        AbortSignal.any([cancellation.current.signal, api.sessionSignal()]),
      );
      if (!live()) return;
      setSaved({ scope, data: result });
      setDraft(undefined);
      setFeedback({
        scope,
        error: "",
        message: "Preferencias guardadas.",
        busy: false,
      });
      try {
        await onSaved();
      } catch {
        if (live())
          setFeedback({
            scope,
            error: "",
            message:
              "Preferencias guardadas; no se pudo actualizar la bandeja. Reintenta la consulta, no el guardado.",
            busy: false,
          });
      }
    } catch (error) {
      if (!live()) return;
      if (
        error instanceof ApiError &&
        [401, 403].includes(error.status) &&
        error.code !== "csrf_failed"
      ) {
        setSaved(undefined);
        setDraft(undefined);
        loaded.reload();
      }
      setFeedback({
        scope,
        error:
          error instanceof ApiError && error.status === 409
            ? "Las preferencias cambiaron en el servidor. Tu propuesta se conserva; descártala y actualiza para revisar la versión vigente."
            : errorOf(error),
        message: "",
        busy: false,
      });
    } finally {
      if (live()) lock.current = false;
    }
  }
  return (
    <Context.Provider
      value={{
        scope,
        grouped: data?.preferences.grouping === true,
        values,
        dirty,
        busy,
        error:
          feedback?.scope === scope
            ? feedback.error || loaded.error
            : loaded.error,
        message: feedback?.scope === scope ? feedback.message : "",
        load: () => {
          if (live()) {
            setEnabled(true);
            loaded.reload();
          }
        },
        change: (name, value) => {
          if (live() && data && values && !busy)
            setDraft({
              scope,
              revision:
                dirty && draft?.scope === scope
                  ? draft.revision
                  : data.revision,
              values: { ...values, [name]: value },
            });
        },
        reduceInformational: () => {
          if (live() && data && values && !busy)
            setDraft({
              scope,
              revision:
                dirty && draft?.scope === scope
                  ? draft.revision
                  : data.revision,
              values: {
                ...values,
                profile_updates: false,
                invitations: true,
                master_publications: false,
                grouping: true,
              },
            });
        },
        save,
        discard: () => {
          if (!live()) return;
          setDraft(undefined);
          setSaved(undefined);
          setFeedback(undefined);
          loaded.reload();
        },
      }}
    >
      {children}
    </Context.Provider>
  );
}
const labels: Record<keyof Values, string> = {
  profile_updates: "Cambios de mi perfil",
  invitations: "Avisos de invitaciones",
  master_publications: "Publicaciones de maestras",
  grouping: "Agrupar avisos por maestra y periodo",
};
export function NotificationPreferencesForm() {
  const preferences = useNotificationPreferences();
  const [open, setOpen] = useState(false);
  return (
    <details
      className="notification-preferences"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <UiIcon name="settings" />
        Preferencias de notificaciones
      </summary>
      {open && (
        <div>
          <p className="muted">
            Los avisos esenciales de seguridad permanecen activos. Estas
            opciones no habilitan correo operativo ni cambian el correo de
            invitación o recuperación.
          </p>
          {preferences.busy && <p role="status">Consultando preferencias…</p>}
          {preferences.error && <p role="alert">{preferences.error}</p>}
          {preferences.values && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void preferences.save();
              }}
            >
              <fieldset disabled={preferences.busy}>
                <ActionBar label="Proponer preferencias">
                  <button
                    type="button"
                    className="secondary"
                    onClick={preferences.reduceInformational}
                  >
                    Reducir avisos informativos
                  </button>
                </ActionBar>
                <p className="muted">
                  Puedes ajustar la propuesta antes de guardar. Seguridad y
                  solicitudes de acceso siguen disponibles.
                </p>
                {(Object.keys(labels) as (keyof Values)[]).map((key) => (
                  <label key={key} className="check">
                    <input
                      type="checkbox"
                      checked={preferences.values![key]}
                      onChange={(event) =>
                        preferences.change(key, event.target.checked)
                      }
                    />
                    {labels[key]}
                  </label>
                ))}
                <div className="notifications-toolbar">
                  <button disabled={!preferences.dirty || preferences.busy}>
                    Guardar preferencias
                  </button>
                  <button
                    className="secondary"
                    type="button"
                    disabled={preferences.busy}
                    onClick={preferences.discard}
                  >
                    Descartar y actualizar
                  </button>
                </div>
              </fieldset>
            </form>
          )}
          {!preferences.values && !preferences.busy && (
            <button className="secondary" onClick={preferences.load}>
              Reintentar preferencias
            </button>
          )}
          {preferences.message && <p role="status">{preferences.message}</p>}
        </div>
      )}
    </details>
  );
}
