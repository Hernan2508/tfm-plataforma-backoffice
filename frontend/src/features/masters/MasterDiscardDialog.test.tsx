// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { MasterDiscardDialog } from "./MasterDiscardDialog";
import { ApiError } from "../../shared/api/accessClient";

afterEach(cleanup);

it.each(["borrador", "importación"] as const)(
  "exige confirmación exacta y permite cancelar %s",
  async (kind) => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(
      <MasterDiscardDialog
        kind={kind}
        name="Matriz Única"
        period="2026-10"
        onConfirm={onConfirm}
        onClose={onClose}
      />,
    );
    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: `Descartar ${kind}`,
    });
    const input = screen.getByLabelText(/Escribe DESCARTAR/);
    expect(button.disabled).toBe(true);
    await userEvent.type(input, "descartar");
    expect(button.disabled).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
    await userEvent.clear(input);
    await userEvent.type(input, "DESCARTAR");
    await userEvent.click(button);
    expect(onConfirm).toHaveBeenCalledOnce();
  },
);

it("enfoca el aviso de conflicto y deja cancelar sin permitir repetir el retiro", async () => {
  const onConfirm = vi.fn().mockRejectedValue(new ApiError(409, "conflict"));
  const onClose = vi.fn();
  render(
    <MasterDiscardDialog
      kind="versión"
      name="Matriz Única"
      period="2026-09"
      onConfirm={onConfirm}
      onClose={onClose}
    />,
  );
  const button = screen.getByRole<HTMLButtonElement>("button", {
    name: "Eliminar versión",
  });
  const input = screen.getByRole<HTMLInputElement>("textbox", {
    name: /ELIMINAR/,
  });
  await userEvent.type(
    screen.getByRole("textbox", { name: "Motivo de eliminación" }),
    "Carga equivocada",
  );
  await userEvent.type(input, "ELIMINAR");
  await userEvent.click(button);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("El registro cambió");
  expect(document.activeElement).toBe(alert);
  expect(button.disabled).toBe(true);
  expect(input.disabled).toBe(true);
  await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(onClose).toHaveBeenCalledOnce();
});
