import { validatePersonNames } from "../../shared/access/personNames";
import { ApiError, type Me } from "../../shared/api/accessClient";
export function acceptsRealInvitationAddress(me: Me) {
  return (
    me.configuration?.mail_policy?.mode === "gmail" &&
    me.configuration.mail_policy.recipient_policy === "test_or_real"
  );
}
export function validateInvitation(
  values: Record<string, string>,
  testOnly: boolean,
) {
  const names = validatePersonNames(values);
  if (names) return names;
  const email = (values.email ?? "").trim();
  if (testOnly && !/^[^\s@]+@[^\s@]+\.test$/i.test(email))
    return {
      message: "Usa un correo de pruebas terminado en .test.",
      fields: {
        email: [
          "En el modo de pruebas solo se admiten direcciones terminadas en .test.",
        ],
      },
    };
}
export function invitationError(reason: unknown) {
  if (!(reason instanceof ApiError) || !reason.fields.email?.length)
    return reason;
  const error = new ApiError(
    reason.status,
    reason.code,
    reason.fields,
    reason.retryAfter,
    reason.serverMessage,
  );
  error.message = `Revisa el correo de la invitación: ${reason.fields.email.join(" ")}`;
  return error;
}
