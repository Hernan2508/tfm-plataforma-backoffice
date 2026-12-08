// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Tooltip } from "./Tooltip";

afterEach(cleanup);
it("muestra ayuda con teclado sin perder la descripción previa y Escape la retira", async () => {
  const user = userEvent.setup();
  render(
    <Tooltip text="Ayuda adicional">
      <button aria-describedby="previous">Control</button>
    </Tooltip>,
  );
  await user.tab();
  const tip = screen.getByRole("tooltip");
  const button = screen.getByRole("button", { name: "Control" });
  expect(button.getAttribute("aria-describedby")).toBe(`previous ${tip.id}`);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(button.getAttribute("aria-describedby")).toBe("previous");
  expect(document.activeElement).toBe(button);
});
it("no interfiere con la acción del botón y se oculta al abrir un panel", async () => {
  const user = userEvent.setup();
  const click = vi.fn();
  const view = render(
    <Tooltip text="Ayuda">
      <button onClick={click}>Abrir</button>
    </Tooltip>,
  );
  await user.click(screen.getByRole("button"));
  expect(click).toHaveBeenCalledOnce();
  view.rerender(
    <Tooltip text="Ayuda">
      <button aria-expanded={true} onClick={click}>
        Abrir
      </button>
    </Tooltip>,
  );
  await user.hover(screen.getByRole("button"));
  expect(screen.queryByRole("tooltip")).toBeNull();
});
