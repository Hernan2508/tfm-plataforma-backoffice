import type { components } from "../../contract";
export type PasswordPolicy = components["schemas"]["PasswordPolicy"];
const classes = {
  uppercase: { label: "Al menos una mayúscula (A–Z)", pattern: /[A-Z]/ },
  digit: { label: "Al menos un número (0–9)", pattern: /[0-9]/ },
  special: {
    label: "Al menos un símbolo, como ! @ # $",
    pattern: /[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/,
  },
};
export function passwordRequirements(password: string, policy: PasswordPolicy) {
  const length = Array.from(password).length;
  return [
    {
      label: `Entre ${policy.min_length} y ${policy.max_length} caracteres`,
      met: length >= policy.min_length && length <= policy.max_length,
    },
    ...policy.required_classes.map((kind) => ({
      label: classes[kind].label,
      met: classes[kind].pattern.test(password),
    })),
  ];
}
export function validateNewPassword(
  values: Record<string, string>,
  policy?: PasswordPolicy,
): { message: string; fields: Record<string, string[]> } | undefined {
  if (!policy)
    return {
      message:
        "No pudimos comprobar los requisitos de contraseña. Carga los requisitos antes de continuar.",
      fields: {
        new_password: ["Los requisitos de contraseña no están disponibles."],
      },
    };
  const missing = passwordRequirements(
    values.new_password ?? "",
    policy,
  ).filter((rule) => !rule.met);
  if (missing.length)
    return {
      message: "La nueva contraseña debe cumplir los requisitos indicados.",
      fields: { new_password: missing.map((rule) => rule.label) },
    };
  return values.new_password !== undefined &&
    values.new_password !== values.new_password_confirm
    ? {
        message: "Las contraseñas nuevas no coinciden.",
        fields: {
          new_password_confirm: [
            "La confirmación debe coincidir con la nueva contraseña.",
          ],
        },
      }
    : undefined;
}
