import { expect, it } from "vitest";
import { actionLabel } from "./activityLabels";
it("identifica los eventos nuevos y sus operaciones de denegación sin cambiar códigos históricos", () => {
  expect(actionLabel("accounts.sessions.revoke")).toBe(
    "Cierre administrativo de sesiones",
  );
  expect(actionLabel("sessions.alias.update")).toBe(
    "Cambio de alias de sesión",
  );
  expect(actionLabel("sessions.revoke_selected")).toBe(
    "Cierre de sesiones seleccionadas",
  );
  expect(actionLabel("reset.confirm")).toBe("Restablecimiento de contraseña");
  for (const operation of [
    "getProfileWorkContext",
    "listOwnSessions",
    "updateOwnSessionAlias",
    "revokeSelectedOwnSessions",
    "listOwnSecurityEvents",
    "compareUserAccess",
    "previewUserSessionsBatch",
    "confirmUserSessionsBatch",
  ])
    expect(actionLabel(operation)).not.toBe("Otra acción");
  expect(actionLabel("account.sessions.revoke")).toBe(
    "Cierre de sesiones del usuario",
  );
  expect(actionLabel("unknown.future.action")).toBe("Otra acción");
});
