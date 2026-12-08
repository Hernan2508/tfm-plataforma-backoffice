import { useRef, useState } from "react";
import { Form, Field, Select } from "../../shared/ui/forms";
import { protectedField } from "./gridTypes";
import type { Draft } from "./model";
import { mastersApi } from "./api";
import { MasterDraftImpact } from "./MasterDraftImpact";
import { validDailyPeriod } from "./periods";
export function MasterStructure({
  masterId,
  draft,
  disabled,
  onChange,
  context,
}: {
  masterId: string;
  draft: Draft;
  disabled: boolean;
  onChange: (work: () => Promise<Draft>) => Promise<void>;
  context?: string;
}) {
  const [mode, setMode] = useState("add");
  const [selected, setSelected] = useState("");
  const [expanded, setExpanded] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  const editable = draft.schema.fields.filter(
    (field) =>
      !field.retired &&
      (mode === "metadata" || (!field.is_key && !protectedField(field))),
  );
  const field = editable.find((field) => field.id === selected) ?? editable[0];
  return (
    <details
      className="card"
      onToggle={(event) => {
        if (event.target === event.currentTarget)
          setExpanded(event.currentTarget.open);
      }}
    >
      <summary>Cambiar estructura de columnas</summary>
      <p>
        Se genera una estructura nueva para este borrador. Las versiones
        publicadas y los valores históricos se conservan.
      </p>
      {expanded && (
        <MasterDraftImpact
          masterId={masterId}
          draft={draft}
          context={context}
          disabled={disabled}
          onReload={() => onChange(() => mastersApi.draft(masterId, draft.id))}
        />
      )}
      <p className="muted">
        Para mostrar u ocultar columnas en esta pantalla usa «Gestionar
        columnas» en la hoja. Retirar un campo cambia la estructura de las
        versiones nuevas y conserva su historia.
      </p>
      <Select
        name="structure-mode"
        label="Cambio de estructura"
        value={mode}
        onChange={setMode}
      >
        <option value="add">Agregar columna</option>
        <option value="rename">Renombrar columna</option>
        <option value="retire">Retirar columna</option>
        <option value="metadata">Editar definición y ejemplo</option>
      </Select>
      {mode !== "add" && (
        <Select
          name="structure-field"
          label="Columna a modificar"
          value={field?.id ?? ""}
          onChange={setSelected}
        >
          {editable.map((field) => (
            <option key={field.id} value={field.id}>
              {field.label}
            </option>
          ))}
        </Select>
      )}
      <p className="muted">
        {mode === "add"
          ? "La columna nueva comienza vacía en las filas existentes; deberá completarse cuando corresponda."
          : mode === "retire"
            ? `Se retirará ${field?.label ?? "la columna seleccionada"} de las versiones nuevas. Sus datos históricos no se borran.`
            : mode === "metadata"
              ? "Se modifica la documentación de la columna, sin crear reglas de validación ni cambiar sus valores."
              : "Se cambia la etiqueta visible conservando el identificador del campo."}{" "}
        {validDailyPeriod(draft.period)
          ? "La columna Fecha conserva sus reglas de protección."
          : "Los campos clave y Periodo conservan sus reglas protegidas."}
      </p>
      {(mode === "add" || field) && (
        <Form
          disabled={disabled}
          key={`${mode}:${field?.id ?? "new"}:${draft.revision}`}
          text="Confirmar cambio de columnas"
          success={false}
          reset={false}
          submit={async (values) => {
            if (disabled) return;
            try {
              await onChange(() =>
                mode === "add"
                  ? mastersApi.addField(masterId, draft.id, {
                      expected_revision: draft.revision,
                      current_password: values.current_password,
                      field: {
                        label: values.label.trim(),
                        source_name: values.source_name.trim(),
                        type: "string",
                        is_key: false,
                        description: values.description.trim() || null,
                        format_hint: values.format_hint.trim() || null,
                        example: values.example.trim() || null,
                      },
                    })
                  : mastersApi.updateField(masterId, draft.id, field!.id, {
                      expected_revision: draft.revision,
                      current_password: values.current_password,
                      ...(mode === "metadata"
                        ? {
                            description: values.description.trim() || null,
                            format_hint: values.format_hint.trim() || null,
                            example: values.example.trim() || null,
                          }
                        : mode === "retire"
                          ? { retired: true as const }
                          : { label: values.label.trim() }),
                    }),
              );
            } finally {
              if (password.current) password.current.value = "";
            }
          }}
        >
          {(mode === "add" || mode === "rename") && (
            <Field
              name="label"
              label="Etiqueta de columna"
              maxLength={150}
              defaultValue={mode === "rename" ? field?.label : ""}
            />
          )}
          {(mode === "add" || mode === "metadata") && (
            <>
              <Field
                name="description"
                label="Descripción registrada"
                required={false}
                maxLength={500}
                defaultValue={
                  mode === "metadata" ? (field?.description ?? "") : ""
                }
              />
              <Field
                name="format_hint"
                label="Formato orientativo"
                required={false}
                maxLength={200}
                defaultValue={
                  mode === "metadata" ? (field?.format_hint ?? "") : ""
                }
              />
              <Field
                name="example"
                label="Ejemplo explícito o sintético"
                required={false}
                maxLength={200}
                defaultValue={mode === "metadata" ? (field?.example ?? "") : ""}
              />
              <p className="muted">
                No se extraen ejemplos de los datos de la hoja. Dejar una
                definición vacía la retira del nuevo esquema; los históricos se
                conservan.
              </p>
            </>
          )}
          {mode === "add" && (
            <Field
              name="source_name"
              label="Nombre de columna en archivos"
              maxLength={150}
            />
          )}
          <label className="field">
            Contraseña actual
            <input
              ref={password}
              name="current_password"
              type="password"
              autoComplete="current-password"
              required
              disabled={disabled}
            />
          </label>
          <label className="check">
            <input type="checkbox" required disabled={disabled} />
            He revisado la columna afectada y el efecto sobre el borrador y sus
            consumidores.
          </label>
        </Form>
      )}
    </details>
  );
}
