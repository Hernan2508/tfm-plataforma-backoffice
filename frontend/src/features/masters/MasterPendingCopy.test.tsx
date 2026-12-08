// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MasterPendingCopy } from "./MasterPendingCopy";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("copia sólo al solicitarlo, espera confirmación y conserva el texto original", async () => {
  const user = userEvent.setup();
  let finish!: () => void;
  const write = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  vi.spyOn(navigator.clipboard, "writeText").mockImplementation(write);
  render(<MasterPendingCopy text={"Columna\tValor\nCódigo\t001"} />);
  expect(write).not.toHaveBeenCalled();
  const button = screen.getByRole("button", { name: "Copiar cambios" });
  await user.click(button);
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(screen.queryByText(/Cambios copiados/)).toBeNull();
  await user.click(button);
  expect(write).toHaveBeenCalledExactlyOnceWith("Columna\tValor\nCódigo\t001");
  await act(async () => finish());
  expect(screen.getByRole("status").textContent).toContain(
    "La copia no guarda ni publica datos",
  );
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toContain(
    "001",
  );
});

it("si el navegador rechaza la copia ofrece la alternativa manual y permite reintentar", async () => {
  const user = userEvent.setup();
  const write = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockRejectedValueOnce(new Error("denied"))
    .mockResolvedValue(undefined);
  render(<MasterPendingCopy text="Sintético" />);
  const button = screen.getByRole("button", { name: "Copiar cambios" });
  await user.click(button);
  expect(screen.getByRole("status").textContent).toContain(
    "Selecciona el texto",
  );
  expect(screen.queryByText(/Cambios copiados/)).toBeNull();
  await user.click(button);
  expect(write).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("status").textContent).toContain("Cambios copiados");
});

it("una copia anterior o pendiente no acredita cambios nuevos", async () => {
  const user = userEvent.setup();
  let finish!: () => void;
  vi.spyOn(navigator.clipboard, "writeText").mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const view = render(<MasterPendingCopy text="Anterior" />);
  await user.click(screen.getByRole("button", { name: "Copiar cambios" }));
  view.rerender(<MasterPendingCopy text="Nuevo" />);
  await act(async () => finish());
  expect(screen.queryByText(/Cambios copiados/)).toBeNull();
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
    "Nuevo",
  );
});

it("mantiene la copia manual cuando clipboard no está disponible", async () => {
  const user = userEvent.setup();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: undefined,
  });
  render(<MasterPendingCopy text="Texto conservado" />);
  await user.click(screen.getByRole("button", { name: "Copiar cambios" }));
  expect(screen.getByRole("status").textContent).toContain(
    "Selecciona el texto",
  );
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
    "Texto conservado",
  );
});
