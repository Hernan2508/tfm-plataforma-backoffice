// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Modal } from "./Modal";
import { dialogControls } from "./dialogFocus";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("foco inicial evita controles deshabilitados y Tab recorre sólo controles visibles", () => {
  const close = vi.fn();
  render(
    <Modal title="Prueba de foco" icon="file" busy onClose={close}>
      <button disabled>No disponible</button>
      <details>
        <summary tabIndex={0}>Opciones</summary>
        <button>Oculto</button>
      </details>
      <button>Disponible</button>
    </Modal>,
  );
  expect(document.activeElement).toBe(screen.getByText("Opciones"));
  const last = screen.getByRole("button", { name: "Disponible" });
  last.focus();
  fireEvent.keyDown(last, { key: "Tab" });
  expect(document.activeElement).toBe(screen.getByText("Opciones"));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(close).not.toHaveBeenCalled();
  expect(
    dialogControls(screen.getByRole("dialog") as HTMLDialogElement),
  ).toHaveLength(2);
});
it("restaura el disparador conectado al cerrar", () => {
  const trigger = document.createElement("button");
  trigger.textContent = "Abrir";
  document.body.append(trigger);
  trigger.focus();
  const rendered = render(
    <Modal title="Restauración" icon="file" onClose={vi.fn()}>
      <button>Acción</button>
    </Modal>,
  );
  rendered.unmount();
  expect(document.activeElement).toBe(trigger);
  trigger.remove();
});
