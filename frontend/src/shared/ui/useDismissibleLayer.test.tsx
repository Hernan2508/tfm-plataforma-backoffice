// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { flushSync } from "react-dom";
import { useRef, useState } from "react";
import { useDismissibleLayer } from "./useDismissibleLayer";
afterEach(cleanup);
it("un clic interno sigue siendo interno aunque su acción retire el elemento antes de llegar a document", async () => {
  const close = vi.fn();
  function Layer() {
    const container = useRef<HTMLDivElement>(null);
    const initial = useRef<HTMLButtonElement>(null);
    const [visible, setVisible] = useState(true);
    useDismissibleLayer(true, container, initial, close);
    return (
      <div ref={container}>
        <button ref={initial}>Cerrar</button>
        {visible && (
          <button onClick={() => flushSync(() => setVisible(false))}>
            Descartar y actualizar
          </button>
        )}
      </div>
    );
  }
  render(<Layer />);
  await userEvent.click(
    screen.getByRole("button", { name: "Descartar y actualizar" }),
  );
  expect(
    screen.queryByRole("button", { name: "Descartar y actualizar" }),
  ).toBeNull();
  expect(close).not.toHaveBeenCalled();
});
it("mantiene cierre por clic exterior y Escape", async () => {
  const close = vi.fn();
  function Layer() {
    const container = useRef<HTMLDivElement>(null);
    const initial = useRef<HTMLButtonElement>(null);
    useDismissibleLayer(true, container, initial, close);
    return (
      <>
        <button>Fuera</button>
        <div ref={container}>
          <button ref={initial}>Dentro</button>
        </div>
      </>
    );
  }
  render(<Layer />);
  await userEvent.click(screen.getByRole("button", { name: "Fuera" }));
  expect(close).toHaveBeenCalledTimes(1);
  await userEvent.keyboard("{Escape}");
  expect(close).toHaveBeenCalledTimes(2);
});
