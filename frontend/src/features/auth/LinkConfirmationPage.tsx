import { accessFieldLabels } from "./formLabels";
import { validateNewPassword } from "./passwordValidation";
import { authApi } from "./api";
import { useLocation } from "react-router";
import { Form } from "../../shared/ui/forms";
import { Notice } from "../../shared/ui/feedback";
import { PasswordFields } from "./PasswordFields";
import { usePasswordPolicy } from "./usePasswordPolicy";
import { useLinkToken } from "./linkToken";
import { useSession } from "./SessionProvider";
import { AccessHeading, AccessBackLink } from "./AccessHeading";

export function LinkConfirmationPage() {
  const invitation = useLocation().pathname === "/invitations/accept";
  const { clearSession } = useSession();
  const token = useLinkToken();
  const policy = usePasswordPolicy();

  return (
    <>
      <AccessHeading
        kind={invitation ? "user" : "key"}
        eyebrow={invitation ? "TU CUENTA TE ESPERA" : "UNA NUEVA CONTRASEÑA"}
        title={
          invitation ? "Activa tu cuenta" : "Establece una nueva contraseña"
        }
        description={
          invitation
            ? "Elige una contraseña personal para completar la invitación. Después podrás iniciar sesión."
            : "Elige una contraseña nueva para tu cuenta. Al terminar, inicia sesión de nuevo."
        }
      />
      {token ? (
        <Form
          fieldLabels={accessFieldLabels}
          validate={(values) => validateNewPassword(values, policy.data)}
          className="access-form"
          validation="access"
          text={invitation ? "Activar cuenta" : "Restablecer contraseña"}
          submit={async (v) => {
            const body = {
              token,
              new_password: v.new_password,
              new_password_confirm: v.new_password_confirm,
            };
            await (invitation
              ? authApi.inviteAccept(body)
              : authApi.resetConfirm(body));
            clearSession(
              invitation
                ? "Cuenta activada. Ya puedes iniciar sesión."
                : "Contraseña actualizada. Inicia sesión de nuevo.",
            );
          }}
        >
          <PasswordFields
            withIcons
            policy={policy.data}
            error={policy.error}
            retry={policy.reload}
          />
        </Form>
      ) : (
        <Notice
          error
          message="El enlace no contiene una invitación o recuperación válida. Solicita uno nuevo."
        />
      )}
      <AccessBackLink />
    </>
  );
}
