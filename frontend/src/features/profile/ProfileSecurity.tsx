import {
  accessFieldLabels,
  validateNewPassword,
  PasswordFields,
  useAuthenticatedSession,
  usePasswordPolicy,
} from "../auth/public";
import { profileApi } from "./api";
import { Form, Field } from "../../shared/ui/forms";
import { SectionHeading } from "../../shared/ui/SectionHeading";
import { PageHeading } from "../../shared/ui/feedback";
import "./profile.css";

import { OwnSessions } from "./OwnSessions";
import { OwnSecurityHistory } from "./OwnSecurityHistory";
import { useProfileNotifications } from "../notifications/public";
import { api } from "../../shared/api/accessClient";
import { permissionsKey } from "../../shared/access/permissions";
import { useState } from "react";
import { UiIcon } from "../../shared/ui/UiIcon";
export function ProfileSecurity({
  timeZone = "America/Lima",
}: {
  timeZone?: string;
}) {
  const { clearSession, me } = useAuthenticatedSession();
  const policy = usePasswordPolicy();
  const { refreshAfterOperation } = useProfileNotifications();
  const [historyVersion, setHistoryVersion] = useState(0);
  const notifySecurity = async (message: string) => {
    setHistoryVersion((value) => value + 1);
    await refreshAfterOperation(message);
  };
  const context = JSON.stringify([
    me.user.id,
    api.sessionGeneration(),
    permissionsKey(me),
  ]);
  return (
    <div className="profile-security">
      <PageHeading
        title="Seguridad"
        detail="Protege tu contraseña y controla tus sesiones."
      />
      <section className="card security-access-panel">
        <SectionHeading
          icon="lock"
          title="Seguridad de acceso"
          detail="Cambiar contraseña"
        />
        <p className="security-password-note">
          <UiIcon name="lock" />
          Al cambiar la contraseña se cerrarán todas tus sesiones.
        </p>
        <Form
          className="security-password-form"
          submitIcon="lock"
          fieldLabels={accessFieldLabels}
          validate={(values) => validateNewPassword(values, policy.data)}
          text="Cambiar contraseña"
          submit={async (v) => {
            await profileApi.passwordChange({
              current_password: v.current_password,
              new_password: v.new_password,
              new_password_confirm: v.new_password_confirm,
            });
            clearSession("Contraseña actualizada. Inicia sesión de nuevo.");
          }}
        >
          <div className="security-password-fields">
            <Field
              name="current_password"
              label="Contraseña actual"
              type="password"
              autoComplete="current-password"
            />
            <PasswordFields
              policy={policy.data}
              error={policy.error}
              retry={policy.reload}
            />
          </div>
        </Form>
      </section>
      <OwnSessions
        key={context}
        context={context}
        timeZone={timeZone}
        clearSession={clearSession}
        notify={notifySecurity}
        currentSession={me.session}
      />
      <OwnSecurityHistory
        key={`history:${context}`}
        revision={historyVersion}
        context={context}
        timeZone={timeZone}
      />
    </div>
  );
}
