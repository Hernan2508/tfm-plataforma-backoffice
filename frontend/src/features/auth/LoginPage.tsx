import { accessFieldLabels } from "./formLabels";
import { Link } from "react-router";
import { Field, Form } from "../../shared/ui/forms";
import { AccessHeading } from "./AccessHeading";
import { useSession } from "./SessionProvider";
import { useId } from "react";

export function LoginPage() {
  const { login } = useSession();
  const rememberHint = useId();

  return (
    <>
      <AccessHeading
        kind="login"
        eyebrow="BIENVENIDO DE NUEVO"
        title="Inicia sesión"
        description="Introduce tus datos para acceder a tu cuenta."
      />
      <Form
        fieldLabels={accessFieldLabels}
        className="access-form"
        validation="access"
        text="Entrar"
        submit={(v) =>
          login({
            email: v.email,
            password: v.password,
            remember_me: v.remember_me === "on",
          })
        }
      >
        <Field
          name="email"
          icon="mail"
          label="Correo"
          type="email"
          autoComplete="username"
          maxLength={254}
          placeholder="correo@ejemplo.com"
        />
        <Field
          name="password"
          icon="lock"
          label="Contraseña"
          type="password"
          autoComplete="current-password"
          placeholder="Tu contraseña"
        />
        <div className="access-form-links access-login-options">
          <label className="access-remember">
            <input
              type="checkbox"
              name="remember_me"
              aria-describedby={rememberHint}
            />
            Recuérdame
          </label>
          <Link to="/password-reset">¿Olvidaste tu contraseña?</Link>
        </div>
        <p id={rememberHint} className="access-remember-hint">
          Mantén la sesión en este equipo hasta 7 días. Cerrar sesión la anula.
        </p>
      </Form>
      <div className="access-invitation-link">
        <span>¿Es tu primera vez?</span>
        <Link to="/create-access">Solicitar acceso</Link>
      </div>
      <p className="access-small-note">
        El acceso se habilita mediante invitación administrativa.
      </p>
    </>
  );
}
