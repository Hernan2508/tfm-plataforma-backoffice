import { Field } from "../../shared/ui/forms";
import { useState } from "react";
import {
  passwordRequirements,
  type PasswordPolicy,
} from "./passwordValidation";
import { UiIcon } from "../../shared/ui/UiIcon";
import "./passwordFields.css";

export function PasswordFields({
  withIcons = false,
  policy,
  error = "",
  retry,
}: {
  withIcons?: boolean;
  policy?: PasswordPolicy;
  error?: string;
  retry?: () => void;
}) {
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const requirements = policy
    ? [
        ...passwordRequirements(password, policy),
        {
          label: "Ambas contraseñas coinciden",
          met:
            password.length > 0 &&
            confirmation.length > 0 &&
            password === confirmation,
        },
      ]
    : [];
  return (
    <>
      <Field
        name="new_password"
        icon={withIcons ? "lock" : undefined}
        label="Nueva contraseña"
        type="password"
        autoComplete="new-password"
        value={password}
        onChange={setPassword}
        hint="Puedes pegar desde tu gestor de contraseñas."
      />
      <Field
        name="new_password_confirm"
        icon={withIcons ? "lock" : undefined}
        visibilityLabel="confirmación de contraseña"
        label="Confirmar nueva contraseña"
        type="password"
        autoComplete="new-password"
        value={confirmation}
        onChange={setConfirmation}
      />
      <section
        className="password-requirements"
        aria-label="Requisitos de la nueva contraseña"
      >
        {!policy ? (
          <p role="status">
            {error
              ? "No pudimos cargar los requisitos de contraseña."
              : "Cargando requisitos de contraseña…"}
          </p>
        ) : (
          <>
            <ul>
              {requirements.map((rule) => (
                <li
                  key={rule.label}
                  className={rule.met ? "is-met" : undefined}
                >
                  <UiIcon name={rule.met ? "check" : "clock"} />
                  <span>
                    <span className="sr-only">
                      {rule.met ? "Cumplido: " : "Pendiente: "}
                    </span>
                    {rule.label}
                  </span>
                </li>
              ))}
            </ul>
            <small>
              Los espacios no cuentan como símbolos. El sistema también
              comprueba contraseñas comunes o similares a tus datos personales.
            </small>
          </>
        )}
        {!policy && error && retry && (
          <button type="button" className="secondary" onClick={retry}>
            Recargar requisitos
          </button>
        )}
      </section>
    </>
  );
}
