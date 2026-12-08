import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Field, Form } from "../../shared/ui/forms";
import { ApiError } from "../../shared/api/accessClient";
import { AccessHeading, AccessBackLink } from "./AccessHeading";
import { useLinkToken, clearLinkToken } from "./linkToken";
import { publicAccessRequestsApi } from "./accessRequestsApi";
import "./accessRequests.css";
export function AccessRequestConfirmationPage() {
  const token = useLinkToken();
  const [confirmed, setConfirmed] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (confirmed || invalid) result.current?.focus();
  }, [confirmed, invalid]);
  return (
    <>
      <AccessHeading
        kind="mail"
        eyebrow="CONFIRMACIÓN DEL CORREO"
        title={confirmed ? "Correo confirmado" : "Confirma tu correo"}
        description={
          confirmed
            ? "Tu solicitud queda pendiente de revisión. Si se aprueba, recibirás una invitación para activar tu cuenta."
            : "Pulsa Confirmar correo para enviar tu solicitud a revisión. Este paso no activa una cuenta ni inicia sesión."
        }
      />
      {confirmed ? (
        <div className="access-result" ref={result} tabIndex={-1}>
          <p role="status">
            Correo confirmado. Un administrador revisará tu solicitud.
          </p>
        </div>
      ) : invalid || !token ? (
        <div className="access-result" ref={result} tabIndex={-1}>
          <p role="alert">
            El enlace no es válido o ha vencido. Puedes solicitar otro enlace si
            corresponde.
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
            />
          </Form>
          <p>Si no recibes un nuevo enlace, envía nuevamente tu solicitud.</p>
          <Link to="/create-access">Enviar una nueva solicitud</Link>
        </div>
      ) : (
        <Form
          className="access-form"
          text="Confirmar correo"
          submitIcon="check"
          success={false}
          submit={async () => {
            try {
              await publicAccessRequestsApi.confirm({ token });
              setConfirmed(true);
              clearLinkToken();
            } catch (error) {
              if (error instanceof ApiError && error.code === "invalid_link") {
                setInvalid(true);
                clearLinkToken();
                return;
              }
              throw error;
            }
          }}
        >
          <p>
            Confirmar el correo no garantiza la aprobación. La cuenta se activa
            posteriormente mediante una invitación.
          </p>
        </Form>
      )}
      <AccessBackLink />
    </>
  );
}
