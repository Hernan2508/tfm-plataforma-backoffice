// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Form, Field } from "./forms";
afterEach(cleanup);
it("un refresco fallido después de guardar no se presenta como fallo de la mutación", async () => {
  const submit = vi.fn().mockResolvedValue(undefined);
  render(
    <Form
      submit={submit}
      onSuccess={async () => {
        throw new Error("sin conexión");
      }}
    >
      <Field name="nombre" label="Nombre" required={false} />
    </Form>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Guardar" }));
  await screen.findByText(/Los cambios se guardaron, pero/);
  expect(screen.getByText("Cambios guardados.")).toBeTruthy();
  expect(submit).toHaveBeenCalledOnce();
  expect(
    screen.getByRole("button", { name: "Guardar" }).hasAttribute("disabled"),
  ).toBe(false);
});
