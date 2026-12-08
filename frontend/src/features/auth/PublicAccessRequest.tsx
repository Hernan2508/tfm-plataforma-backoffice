import { useEffect, useId, useRef, useState } from "react";
import type { components } from "../../contract";
import { Field, Form } from "../../shared/ui/forms";
import { validatePersonNames } from "../../shared/access/personNames";
import { useLoad } from "../../shared/hooks/useLoad";
import { UiIcon } from "../../shared/ui/UiIcon";
import { AccessHeading, AccessBackLink } from "./AccessHeading";
import { publicAccessRequestsApi } from "./accessRequestsApi";
const explanation =
  "Confirma tu correo para que un administrador revise tu solicitud. Si se aprueba, recibirás una invitación para activar tu cuenta";
export function PublicAccessRequest() {
  const options = useLoad(
    "public-access-request-options",
    publicAccessRequestsApi.options,
  );
  const areas =
    options.data?.areas.filter(
      (area) => area.code === "COM" || area.code === "STC",
    ) ?? [];
  const [selected, setSelected] = useState<
    components["schemas"]["PublicAccessRequestArea"]["code"][]
  >([]);
  const [sent, setSent] = useState(false);
  const [email, setEmail] = useState("");
  const intent = useRef<{ key: string; id: string } | undefined>(undefined);
  const reasonId = useId();
  const identityHeading = useId();
  const areasHeading = useId();
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (sent) result.current?.focus();
  }, [sent]);
  return (
    <>
      <AccessHeading
        kind="user"
        title="Solicitar acceso"
        description={
          sent
            ? explanation
            : "Completa tus datos. Primero confirmaremos tu correo."
        }
      />
      {sent ? (
        <div className="access-result" ref={result} tabIndex={-1}>
          <p role="status">
            Solicitud recibida. Si corresponde, recibirás un enlace para
            confirmar tu correo.
          </p>
          <p>{explanation}.</p>
          <p>Enviar una solicitud no crea una cuenta ni concede acceso.</p>
          <details className="access-request-resend">
            <summary>¿No encuentras el correo de confirmación?</summary>
            <p>
              Revisa también el correo no deseado. Puedes solicitar otro enlace
              si corresponde.
            </p>
            <Form
              className="access-form"
              validation="access"
              text="Reenviar confirmación"
              submitIcon="mail"
              reset={false}
              success="Si corresponde, recibirás otro enlace de confirmación."
              submit={(values) =>
                publicAccessRequestsApi.resend({ email: values.email.trim() })
              }
            >
              <Field
                name="email"
                label="Correo electrónico"
                type="email"
                autoComplete="email"
                maxLength={254}
                defaultValue={email}
              />
            </Form>
          </details>
        </div>
      ) : (
        <>
          {options.busy && <p role="status">Cargando áreas disponibles…</p>}
          {(options.error || (!options.busy && !areas.length)) && (
            <div role="alert">
              <p>
                No pudimos cargar las áreas disponibles para solicitar acceso.
              </p>
              <button className="secondary" onClick={options.reload}>
                Reintentar áreas
              </button>
            </div>
          )}
          <Form
            className="access-form access-request-form"
            validation="access"
            text="Solicitar acceso"
            submitIcon="mail"
            success={false}
            reset={false}
            disabled={options.busy || !!options.error || !areas.length}
            fieldLabels={{
              first_name: "Nombres",
              last_name: "Apellidos",
              email: "Correo electrónico",
              area_codes: "Áreas solicitadas",
              reason: "Motivo",
            }}
            validate={(values) => {
              const names = validatePersonNames(values);
              if (names) return names;
              if (
                !selected.length ||
                selected.some(
                  (code) => !areas.some((area) => area.code === code),
                )
              )
                return {
                  message: "Selecciona al menos un área disponible.",
                  fields: {},
                };
              if (!values.reason?.trim())
                return {
                  message: "Escribe brevemente para qué necesitas acceso.",
                  fields: {},
                };
            }}
            submit={async (values) => {
              const payload = {
                first_name: values.first_name.trim(),
                last_name: values.last_name.trim(),
                email: values.email.trim(),
                area_codes: areas
                  .filter((area) => selected.includes(area.code))
                  .map((area) => area.code),
                reason: values.reason.trim(),
              };
              const key = JSON.stringify(payload);
              if (intent.current?.key !== key)
                intent.current = { key, id: crypto.randomUUID() };
              await publicAccessRequestsApi.submit({
                ...payload,
                request_id: intent.current.id,
              });
              setEmail(payload.email);
              setSent(true);
            }}
          >
            <div
              className="access-request-identity"
              role="group"
              aria-labelledby={identityHeading}
            >
              <h2 id={identityHeading}>
                <UiIcon name="user" /> Datos de contacto
              </h2>
              <div className="access-request-names">
                <Field
                  name="first_name"
                  label="Nombres"
                  icon="user"
                  placeholder="Ej. Ana"
                  autoComplete="given-name"
                  maxLength={150}
                />
                <Field
                  name="last_name"
                  label="Apellidos"
                  icon="user"
                  placeholder="Ej. Ramírez"
                  autoComplete="family-name"
                  maxLength={150}
                />
              </div>
              <Field
                name="email"
                label="Correo electrónico"
                type="email"
                autoComplete="email"
                maxLength={254}
                icon="mail"
                placeholder="nombre@ejemplo.com"
              />
            </div>
            <div
              className="access-request-areas"
              role="group"
              aria-labelledby={areasHeading}
            >
              <h2 id={areasHeading}>
                <UiIcon name="catalog" /> Áreas solicitadas
              </h2>
              {areas.map((area) => (
                <label className="check" key={area.code}>
                  <input
                    type="checkbox"
                    checked={selected.includes(area.code)}
                    onChange={(event) =>
                      setSelected(
                        event.target.checked
                          ? [...selected, area.code]
                          : selected.filter((code) => code !== area.code),
                      )
                    }
                  />
                  <span>
                    <strong>{area.code}</strong>
                    {area.name !== area.code && ` · ${area.name}`}
                  </span>
                  <UiIcon name="catalog" />
                </label>
              ))}
            </div>
            <div className="field">
              <label htmlFor={reasonId}>¿Para qué necesitas acceso?</label>
              <div className="access-request-reason">
                <UiIcon name="edit" />
                <textarea
                  id={reasonId}
                  name="reason"
                  required
                  maxLength={500}
                  rows={2}
                  placeholder="Ej.: consultar Matriz Única."
                  aria-describedby={`${reasonId}-hint`}
                />
              </div>
              <small id={`${reasonId}-hint`}>
                Hasta 500 caracteres. No incluyas contraseñas ni información
                sensible.
              </small>
            </div>
            <p className="access-help-note">
              <UiIcon name="shield" /> Confirmar tu correo no concede permisos.
              El acceso requiere aprobación.
            </p>
          </Form>
        </>
      )}
      <AccessBackLink />
    </>
  );
}
