// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PasswordFields } from "./PasswordFields";
import {
  passwordRequirements,
  validateNewPassword,
  type PasswordPolicy,
} from "./passwordValidation";
import { Form } from "../../shared/ui/forms";
import { authApi } from "./api";
import { usePasswordPolicy } from "./usePasswordPolicy";
import { api } from "../../shared/api/accessClient";
const policy: PasswordPolicy = {
  min_length: 15,
  max_length: 128,
  required_classes: ["uppercase", "digit", "special"],
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it("muestra los cinco requisitos vivos y preserva pegar y Mostrar", async () => {
  const user = userEvent.setup();
  render(<PasswordFields policy={policy} />);
  expect(screen.getAllByText(/^Pendiente:$/)).toHaveLength(5);
  const first = screen.getByLabelText("Nueva contraseña");
  await user.click(first);
  await user.paste("A1!abcdefghijkl");
  expect(screen.getAllByText(/^Cumplido:$/)).toHaveLength(4);
  await user.type(
    screen.getByLabelText("Confirmar nueva contraseña"),
    "A1!abcdefghijkl",
  );
  expect(screen.getAllByText(/^Cumplido:$/)).toHaveLength(5);
  await user.click(
    screen.getByRole("button", { name: "Mostrar nueva contraseña" }),
  );
  expect(first.getAttribute("type")).toBe("text");
  expect((first as HTMLInputElement).value).toBe("A1!abcdefghijkl");
  expect(first.getAttribute("autocomplete")).toBe("new-password");
});
it("cuenta puntos de código, respeta límites y no normaliza ni recorta", () => {
  for (const length of [15, 128]) {
    const password = "A1!" + "😀".repeat(length - 3);
    expect(
      validateNewPassword(
        { new_password: password, new_password_confirm: password },
        policy,
      ),
    ).toBeUndefined();
  }
  for (const length of [14, 129])
    expect(
      passwordRequirements("A1!" + "😀".repeat(length - 3), policy)[0].met,
    ).toBe(false);
  const exact = " A1!abcdefghijkl ";
  expect(
    validateNewPassword(
      { new_password: exact, new_password_confirm: exact.trim() },
      policy,
    )?.fields.new_password_confirm,
  ).toBeTruthy();
  const unusual = passwordRequirements("Á١😀              ", policy);
  expect(unusual.slice(1).every((rule) => !rule.met)).toBe(true);
  expect(passwordRequirements("A1               ", policy).at(-1)?.met).toBe(
    false,
  );
});
it("valida antes del POST y nunca da por cumplida una política ausente", async () => {
  const submit = vi.fn().mockResolvedValue(undefined);
  render(
    <Form
      submit={submit}
      validate={(values) => validateNewPassword(values, policy)}
    >
      <PasswordFields policy={policy} />
    </Form>,
  );
  await userEvent.type(
    screen.getByLabelText("Nueva contraseña"),
    "abcdefghijklmnop",
  );
  await userEvent.type(
    screen.getByLabelText("Confirmar nueva contraseña"),
    "abcdefghijklmnop",
  );
  await userEvent.click(screen.getByRole("button", { name: "Guardar" }));
  expect(submit).not.toHaveBeenCalled();
  expect(
    validateNewPassword({
      new_password: "A1!abcdefghijkl",
      new_password_confirm: "A1!abcdefghijkl",
    }),
  ).toBeTruthy();
});
it("presenta carga, error y recuperación desde la política del servidor", async () => {
  const request = vi
    .spyOn(authApi, "passwordPolicy")
    .mockRejectedValueOnce(new Error("sin servicio"))
    .mockResolvedValue(policy);
  function View() {
    const data = usePasswordPolicy();
    return (
      <PasswordFields
        policy={data.data}
        error={data.error}
        retry={data.reload}
      />
    );
  }
  render(<View />);
  expect(screen.getByText("Cargando requisitos de contraseña…")).toBeTruthy();
  await screen.findByText("No pudimos cargar los requisitos de contraseña.");
  expect(screen.queryByText(/^Cumplido:$/)).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Recargar requisitos" }),
  );
  await waitFor(() =>
    expect(screen.getByText("Entre 15 y 128 caracteres")).toBeTruthy(),
  );
  expect(request).toHaveBeenCalledTimes(2);
});
