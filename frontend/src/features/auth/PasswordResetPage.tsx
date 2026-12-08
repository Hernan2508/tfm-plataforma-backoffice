import { accessFieldLabels } from "./formLabels";
import { authApi } from "./api";
import { useState } from "react";
import { Field, Form } from "../../shared/ui/forms";
import { AccessHeading, AccessBackLink } from "./AccessHeading";
import { AccessIcon } from "./AccessIcon";
import { UiIcon } from "../../shared/ui/UiIcon";

export function PasswordResetPage() {
  const [sent, setSent] = useState(false);

  return (
    <>
      <AccessHeading
        kind="mail"
        title="Recupera tu contraseña"
        description={
          sent
            ? "Revisa el correo y sigue las instrucciones si recibes un mensaje."
            : "Escribe el correo de tu cuenta. Te enviaremos un enlace para crear una nueva contraseña."
        }
      />
      {sent ? (
        <div className="access-result">
          <AccessIcon kind="mail" />
          <p role="status">
            Si la cuenta puede recuperar el acceso, recibirá las instrucciones.
            Revisa tu correo.
          </p>
          <p>
            El enlace es temporal y solo puede usarse una vez. Si no encuentras
            el mensaje, revisa también el correo no deseado.
          </p>
        </div>
      ) : (
        <Form
          fieldLabels={accessFieldLabels}
          className="access-form access-recovery-form"
          validation="access"
          text="Solicitar enlace"
          submitIcon="mail"
          onSuccess={() => setSent(true)}
          submit={(v) => authApi.resetRequest({ email: v.email })}
        >
          <Field
            name="email"
            icon="mail"
            label="Correo"
            type="email"
            autoComplete="email"
            maxLength={254}
            placeholder="nombre@ejemplo.com"
          />
          <p className="access-recovery-note">
            <UiIcon name="lock" />
            El enlace es temporal y solo puede usarse una vez.
          </p>
        </Form>
      )}
      <AccessBackLink />
    </>
  );
}
