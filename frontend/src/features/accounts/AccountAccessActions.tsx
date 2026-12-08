import {
  api,
  ApiError,
  type Me,
  type User,
} from "../../shared/api/accessClient";
import { can, permissionsKey } from "../../shared/access/permissions";
import { useLoad } from "../../shared/hooks/useLoad";
import { personalDate } from "../../shared/personalTime";
import { Form, Field } from "../../shared/ui/forms";
import { accountFieldLabels } from "./formLabels";
import { accountsApi } from "./api";
import { useState } from "react";
import { InvitationDelivery } from "./InvitationDelivery";
import {
  acceptsRealInvitationAddress,
  invitationError,
} from "./invitationValidation";
export function AccountAccessActions({
  me,
  user,
  busy,
  onDirty,
  onBusy,
  changed,
  onDenied,
  notifyOperation = async () => {},
}: {
  me: Me;
  user: User;
  busy: boolean;
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
  changed: (user?: User) => Promise<void>;
  onDenied: () => void;
  notifyOperation?: (message: string) => Promise<void>;
}) {
  const [version, setVersion] = useState(0);
  const hasAuthority =
    user.id !== me.user.id &&
    (
      [
        "accounts.read",
        "accounts.create",
        "accounts.deactivate",
        "accounts.reactivate",
        "accounts.sessions.revoke",
        "capabilities.read",
      ] as const
    ).some((capability) => can(me, capability, user.scope_id));
  const management = useLoad(
    JSON.stringify([
      "account-invitation",
      me.user.id,
      user.id,
      permissionsKey(me),
      api.sessionGeneration(),
      version,
    ]),
    (signal) =>
      hasAuthority
        ? accountsApi.accessManagement(user.id, signal)
        : Promise.resolve(undefined),
  );
  const invitation = management.data?.invitation;
  const actions = [
    {
      action: "deactivate" as const,
      capability: "accounts.deactivate" as const,
      title: "Desactivar usuario",
      show: user.status !== "inactive",
      description: "Invalida sesiones y enlaces; conserva el historial.",
    },
    {
      action: "reactivate" as const,
      capability: "accounts.reactivate" as const,
      title: "Reactivar por invitación",
      show: user.status === "inactive",
      description:
        "El usuario deberá activar una nueva invitación. Necesitará contraseña y permisos nuevos.",
    },
    {
      action: "invitations/resend" as const,
      capability: "accounts.create" as const,
      title: "Reenviar invitación",
      show: user.status === "pending" && invitation?.can_resend === true,
      description: acceptsRealInvitationAddress(me)
        ? "Solicita una nueva invitación al correo registrado. Las direcciones .test se capturan en el buzón de pruebas."
        : "Solicita una nueva invitación al correo de pruebas terminado en .test.",
    },
    {
      action: "sessions/revoke-all" as const,
      capability: "accounts.sessions.revoke" as const,
      title: "Cerrar todas las sesiones",
      show: true,
      description: "El acceso requerirá un nuevo inicio de sesión.",
    },
  ].filter((a) => a.show && can(me, a.capability, user.scope_id));
  if (!hasAuthority) return null;
  return (
    <section
      key={version}
      className="account-management"
      onInputCapture={() => onDirty(true)}
    >
      <h3>Gestionar acceso</h3>
      <section className="account-invitation">
        <h4>Invitación</h4>
        {management.busy ? (
          <p role="status">Consultando estado de invitación…</p>
        ) : invitation ? (
          <>
            <p>
              {
                {
                  pending: "Pendiente de aceptación",
                  expired: "Invitación vencida",
                  activated: "Invitación activada con aceptación registrada",
                  unavailable: "Aceptación de invitación no acreditada",
                }[invitation.state]
              }
            </p>
            {invitation.expires_at && (
              <p>
                Vigencia: {personalDate(invitation.expires_at)} · America/Lima
              </p>
            )}
            {invitation.state === "activated" && invitation.activated_at && (
              <p>
                Activación registrada: {personalDate(invitation.activated_at)} ·
                America/Lima
              </p>
            )}
            <p className="muted">
              El estado de la cuenta y el uso o invalidación de un enlace no
              prueban por sí solos que se haya aceptado una invitación.
            </p>
            <InvitationDelivery delivery={invitation.delivery} />
          </>
        ) : (
          <p>Estado de invitación no consultable con el acceso actual.</p>
        )}
      </section>
      {version > 0 && (
        <p role="status" className="muted">
          Acción aplicada. Se han limpiado los motivos y confirmaciones
          anteriores.
        </p>
      )}
      {actions.map((a) => (
        <details key={a.action}>
          <summary>{a.title}</summary>
          <p>{a.description}</p>
          <Form
            fieldLabels={accountFieldLabels}
            text={a.title}
            success={false}
            onSuccess={async () => {
              if (
                a.action === "invitations/resend" ||
                a.action === "reactivate"
              )
                await notifyOperation("Invitación solicitada.");
            }}
            disabled={busy}
            submit={async (v) => {
              onBusy(true);
              try {
                const updated = await accountsApi.userAction(
                  user.id,
                  a.action,
                  { reason: v.reason },
                );
                await changed(updated || undefined);
                setVersion((previous) => previous + 1);
                onDirty(false);
              } catch (error) {
                if (
                  error instanceof ApiError &&
                  [401, 403, 404].includes(error.status)
                )
                  onDenied();
                throw a.action === "invitations/resend" ||
                  a.action === "reactivate"
                  ? invitationError(error)
                  : error;
              } finally {
                onBusy(false);
              }
            }}
          >
            <Field name="reason" label="Motivo" maxLength={500} />
            <label className="check">
              <input type="checkbox" required />
              Confirmo esta acción para {user.display_name}
            </label>
          </Form>
        </details>
      ))}
    </section>
  );
}
