import { useState } from "react";
import type { components } from "../../contract";
import { api, ApiError } from "../../shared/api/accessClient";
import { Form, Field } from "../../shared/ui/forms";
import { UiIcon } from "../../shared/ui/UiIcon";
import { profileApi } from "./api";
type Session = components["schemas"]["OwnSession"];
export function SessionAlias({
  session,
  onSaved,
  onReload,
  disabled,
}: {
  session: Session;
  onSaved: () => Promise<void>;
  onReload: () => void;
  disabled: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  return (
    <div className="session-alias">
      {!editing ? (
        <button
          className="secondary profile-secondary-action"
          aria-label={`Editar alias de ${session.alias ?? "sesión sin alias"}`}
          disabled={disabled}
          onClick={() => {
            setConflict(false);
            setEditing(true);
          }}
        >
          <UiIcon name="edit" />
          Editar alias
        </button>
      ) : (
        <>
          <Form
            disabled={disabled}
            className="configuration-action-form"
            submitIcon="check"
            text="Guardar alias"
            success={false}
            reset={false}
            fieldLabels={{ alias: "Alias" }}
            submit={async (values) => {
              setSaving(true);
              const generation = api.sessionGeneration();
              try {
                await profileApi.alias(session.id, {
                  alias: values.alias.trim() || null,
                  expected_alias: session.alias,
                });
                if (generation !== api.sessionGeneration()) return;
                setEditing(false);
                await onSaved();
              } catch (reason) {
                if (
                  reason instanceof ApiError &&
                  [404, 409].includes(reason.status)
                )
                  setConflict(true);
                throw reason;
              } finally {
                if (generation === api.sessionGeneration()) setSaving(false);
              }
            }}
          >
            <Field
              name="alias"
              label="Alias de esta sesión (opcional)"
              required={false}
              maxLength={80}
              defaultValue={session.alias ?? ""}
              hint="Un nombre elegido por ti; no verifica el dispositivo. Vacío retira el alias."
            />
          </Form>
          {conflict && (
            <button
              className="secondary profile-secondary-action"
              disabled={saving || disabled}
              onClick={() => {
                setEditing(false);
                onReload();
              }}
            >
              <UiIcon name="clock" />
              Descartar alias pendiente y actualizar sesiones
            </button>
          )}
          <button
            className="secondary profile-secondary-action"
            onClick={() => setEditing(false)}
            disabled={saving || disabled}
          >
            <UiIcon name="close" />
            Cancelar alias
          </button>
        </>
      )}
    </div>
  );
}
