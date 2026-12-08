import { useEffect, useId, useRef, useState } from "react";
import { Form, Field } from "../../shared/ui/forms";
import { Modal } from "../../shared/ui/Modal";
import { SectionHeading } from "../../shared/ui/SectionHeading";
import { UiIcon } from "../../shared/ui/UiIcon";
import { validatePersonNames } from "../../shared/access/personNames";
import { api } from "../../shared/api/accessClient";
import { personalDate } from "../../shared/personalTime";
import { profileApi } from "./api";
import type { Profile } from "./model";
import "../../shared/ui/ConfigurationActions.css";
const fields = [
  "first_name",
  "last_name",
  "age",
  "city",
  "phone",
  "extension",
  "job_title",
] as const;
type Draft = Record<(typeof fields)[number], string>;
function draftOf(profile: Profile): Draft {
  return Object.fromEntries(
    fields.map((field) => [field, String(profile[field] ?? "")]),
  ) as Draft;
}
export function ProfileEditor({
  profile,
  onSaved,
  timeZone = "America/Lima",
}: {
  profile: Profile;
  onSaved: (profile: Profile) => Promise<void>;
  timeZone?: string;
}) {
  const [edit, setEdit] = useState<{ original: Draft; values: Draft }>();
  const [saving, setSaving] = useState(false);
  const [discard, setDiscard] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const discardNotice = useRef<HTMLParagraphElement>(null);
  const formId = useId();
  const editing = !!edit;
  const dirty =
    !!edit &&
    fields.some((field) => edit.original[field] !== edit.values[field]);
  useEffect(() => {
    if (!dirty && !saving) return;
    const prevent = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [dirty, saving]);
  useEffect(() => {
    if (!editing) return;
    if (discard) discardNotice.current?.focus();
    else
      document
        .getElementById(formId)
        ?.querySelector<HTMLInputElement>("input")
        ?.focus();
  }, [discard, editing, formId]);
  function close() {
    setEdit(undefined);
    setDiscard(false);
    requestAnimationFrame(() => trigger.current?.focus());
  }
  function requestClose() {
    if (!saving) {
      if (dirty) setDiscard(true);
      else close();
    }
  }
  const change = (field: keyof Draft) => (value: string) =>
    setEdit(
      (previous) =>
        previous && {
          ...previous,
          values: { ...previous.values, [field]: value },
        },
    );
  return (
    <section className="card profile-details">
      <div className="profile-details-heading">
        <SectionHeading
          icon="user"
          title="Datos personales y contacto laboral"
        />
        <button
          ref={trigger}
          className="secondary profile-secondary-action"
          onClick={() => {
            const values = draftOf(profile);
            setEdit({ original: values, values: { ...values } });
            setDiscard(false);
          }}
        >
          <UiIcon name="edit" />
          Editar mi perfil
        </button>
      </div>
      <div className="profile-summary-layout">
        <div className="profile-summary-groups">
          {(
            [
              {
                id: "personal",
                title: "Datos personales",
                icon: "user",
                items: [
                  ["Nombres", profile.first_name],
                  ["Apellidos", profile.last_name],
                  ["Edad", profile.age],
                  ["Ciudad", profile.city],
                ],
              },
              {
                id: "contact",
                title: "Contacto laboral",
                icon: "mail",
                items: [
                  ["Correo", profile.email],
                  ["Teléfono laboral", profile.phone],
                  ["Anexo", profile.extension],
                  ["Cargo", profile.job_title],
                ],
              },
            ] as const
          ).map((group) => (
            <section
              className="profile-summary-group"
              key={group.id}
              aria-labelledby={`${formId}-${group.id}`}
            >
              <h3 id={`${formId}-${group.id}`}>
                <UiIcon name={group.icon} />
                {group.title}
              </h3>
              <dl className="profile-summary-list">
                {group.items.map(([label, value]) => (
                  <div key={label}>
                    <dt>
                      {label}
                      {label === "Correo" && (
                        <span className="profile-summary-readonly">
                          <UiIcon name="lock" />
                          Solo lectura
                        </span>
                      )}
                    </dt>
                    <dd>
                      {value === null || value === "" ? (
                        <span className="profile-summary-empty">
                          Sin indicar
                        </span>
                      ) : (
                        value
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
              {group.id === "contact" && (
                <p className="profile-summary-privacy">
                  <UiIcon name="shield" />
                  <span>
                    Teléfono, anexo y cargo: solo tú puedes verlos. El cargo no
                    cambia tus permisos.
                  </span>
                </p>
              )}
            </section>
          ))}
        </div>
      </div>
      <footer className="profile-summary-footer">
        <UiIcon name="clock" />
        <span>
          Última actualización:{" "}
          <time dateTime={profile.updated_at}>
            {personalDate(profile.updated_at, timeZone)}
          </time>{" "}
          · {timeZone}
        </span>
      </footer>
      {edit && (
        <Modal
          icon="user"
          className="profile-edit-modal"
          title="Editar mi perfil"
          busy={saving}
          closeLabel="Cerrar edición de perfil"
          onClose={requestClose}
          footer={
            <div className="profile-section-actions">
              {discard ? (
                <>
                  <button
                    className="secondary profile-secondary-action"
                    onClick={() => setDiscard(false)}
                  >
                    <UiIcon name="edit" />
                    Seguir editando
                  </button>
                  <button
                    className="secondary profile-secondary-action"
                    onClick={close}
                  >
                    <UiIcon name="close" />
                    Descartar cambios
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="secondary profile-secondary-action"
                    disabled={saving}
                    onClick={requestClose}
                  >
                    <UiIcon name="close" />
                    Cancelar
                  </button>
                  <button
                    className="configuration-action"
                    type="submit"
                    form={formId}
                    disabled={!dirty || saving}
                  >
                    <UiIcon name="check" />
                    {saving ? "Guardando…" : "Guardar mi perfil"}
                  </button>
                </>
              )}
            </div>
          }
        >
          {discard && (
            <p
              className="notice"
              role="alert"
              tabIndex={-1}
              ref={discardNotice}
            >
              Tienes cambios sin guardar. Puedes seguir editando o descartarlos.
            </p>
          )}
          <p role="status">
            {dirty ? "Tienes cambios sin guardar." : "Sin cambios pendientes."}
          </p>
          <Form
            id={formId}
            submitButton={false}
            reset={false}
            success={false}
            validation="access"
            className="profile-editor-form"
            disabled={discard}
            fieldLabels={{
              first_name: "Nombres",
              last_name: "Apellidos",
              age: "Edad",
              city: "Ciudad",
              phone: "Teléfono laboral",
              extension: "Anexo",
              job_title: "Cargo",
            }}
            validate={(
              values,
            ):
              | { message: string; fields: Record<string, string[]> }
              | undefined => {
              const names = validatePersonNames(values);
              if (names) return names;
              if (
                values.age &&
                (!/^\d+$/.test(values.age) || Number(values.age) > 120)
              )
                return {
                  message: "Revisa la edad.",
                  fields: {
                    age: [
                      "Introduce un número entero entre 0 y 120, o deja el campo vacío.",
                    ],
                  },
                };
              if (
                values.phone.trim() &&
                (!/^\+?[0-9() -]+$/.test(values.phone.trim()) ||
                  (values.phone.match(/\d/g)?.length ?? 0) < 7 ||
                  (values.phone.match(/\d/g)?.length ?? 0) > 15)
              )
                return {
                  message: "Revisa el teléfono laboral.",
                  fields: {
                    phone: [
                      "Introduce entre 7 y 15 dígitos, con + inicial opcional, espacios, paréntesis o guiones.",
                    ],
                  },
                };
            }}
            submit={async (values) => {
              if (!dirty || saving) return;
              setSaving(true);
              const generation = api.sessionGeneration();
              try {
                const value = await profileApi.update({
                  first_name: values.first_name.trim(),
                  last_name: values.last_name.trim(),
                  age: values.age.trim() ? Number(values.age) : null,
                  city: values.city.trim() || null,
                  phone: values.phone.trim() || null,
                  extension: values.extension.trim() || null,
                  job_title: values.job_title.trim() || null,
                });
                if (generation !== api.sessionGeneration()) return;
                await onSaved(value);
                close();
              } finally {
                if (generation === api.sessionGeneration()) setSaving(false);
              }
            }}
          >
            <p className="muted">
              Nombres y apellidos son obligatorios y forman el nombre completo,
              de hasta 150 caracteres.
            </p>
            <div className="filters">
              <Field
                name="first_name"
                label="Nombres"
                maxLength={150}
                autoComplete="given-name"
                value={edit.values.first_name}
                onChange={change("first_name")}
              />
              <Field
                name="last_name"
                label="Apellidos"
                maxLength={150}
                autoComplete="family-name"
                value={edit.values.last_name}
                onChange={change("last_name")}
              />
            </div>
            <div className="filters">
              <Field
                name="age"
                label="Edad (opcional)"
                required={false}
                maxLength={3}
                value={edit.values.age}
                onChange={change("age")}
                hint="Número entero de 0 a 120."
              />
              <Field
                name="city"
                label="Ciudad (opcional)"
                required={false}
                maxLength={120}
                autoComplete="address-level2"
                value={edit.values.city}
                onChange={change("city")}
              />
            </div>
            <div className="filters">
              <Field
                name="phone"
                label="Teléfono laboral (opcional)"
                type="tel"
                required={false}
                maxLength={32}
                autoComplete="tel"
                value={edit.values.phone}
                onChange={change("phone")}
              />
              <Field
                name="extension"
                label="Anexo (opcional)"
                required={false}
                maxLength={16}
                value={edit.values.extension}
                onChange={change("extension")}
              />
            </div>
            <Field
              name="job_title"
              label="Cargo (opcional)"
              required={false}
              maxLength={120}
              autoComplete="organization-title"
              value={edit.values.job_title}
              onChange={change("job_title")}
            />
            <div className="profile-readonly">
              <span>Correo</span>
              <strong>{profile.email}</strong>
              <small>El correo no se modifica desde tu perfil.</small>
            </div>
          </Form>
        </Modal>
      )}
    </section>
  );
}
