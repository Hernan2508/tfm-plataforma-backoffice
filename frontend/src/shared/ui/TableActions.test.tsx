// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { TableIconAction, TableActionLegend } from "./TableActions";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it.each(["left", "right", "visible"])(
  "foco revela icono %s solo en el scroll horizontal más cercano",
  async (edge) => {
    render(
      <div data-testid="outer" style={{ overflowX: "auto" }}>
        <div data-testid="inner" style={{ overflowX: "auto" }}>
          <TableIconAction icon="download" label="Exportar" tone="view" />
        </div>
      </div>,
    );
    const outer = screen.getByTestId("outer");
    const inner = screen.getByTestId("inner");
    for (const region of [outer, inner]) {
      Object.defineProperties(region, {
        clientWidth: { value: 230 },
        scrollWidth: { value: 700 },
      });
      region.scrollLeft = 100;
      region.scrollTop = 73;
      vi.spyOn(region, "getBoundingClientRect").mockReturnValue({
        left: 20,
      } as DOMRect);
    }
    const button = screen.getByRole("button", { name: "Exportar" });
    vi.spyOn(button, "getBoundingClientRect").mockImplementation(() => {
      const left =
        (edge === "left" ? 18 : edge === "right" ? 220 : 100) -
        (inner.scrollLeft - 100);
      return { left, right: left + 44, top: 200, bottom: 244 } as DOMRect;
    });
    await userEvent.tab();
    expect(inner.scrollLeft).toBe(
      edge === "left" ? 90 : edge === "right" ? 122 : 100,
    );
    expect(outer.scrollLeft).toBe(100);
    expect(inner.scrollTop).toBe(73);
    expect(outer.scrollTop).toBe(73);
    const bounds = button.getBoundingClientRect();
    expect(bounds.left).toBeGreaterThanOrEqual(28);
    expect(bounds.right).toBeLessThanOrEqual(242);
    const tip = document.querySelector<HTMLElement>(".table-action-tooltip")!;
    expect(parseFloat(tip.style.left)).toBe(bounds.right);
  },
);
it.each(
  [320, 390].flatMap((width) =>
    [false, true].flatMap((modal) =>
      [false, true].map((last) => ({ width, modal, last })),
    ),
  ),
)(
  "tooltip completo en $width px; modal=$modal, último=$last",
  async ({ width, modal, last }) => {
    vi.stubGlobal("innerWidth", width);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const left = this.tagName === "DIALOG" ? 16 : last ? width - 70 : 30;
        if (this.classList.contains("table-action-tooltip"))
          return {
            width: Math.min(240, parseFloat(this.style.maxWidth)),
            height: 56,
          } as DOMRect;
        return {
          left,
          right: this.tagName === "DIALOG" ? width - 16 : left + 44,
          top: 0,
          bottom: this.tagName === "DIALOG" ? 600 : 44,
        } as DOMRect;
      },
    );
    const action = (
      <div style={{ overflow: "auto" }}>
        <TableIconAction
          icon="trash"
          label="Retirar designación de una persona sintética"
          tone="remove"
        />
      </div>
    );
    render(modal ? <dialog open>{action}</dialog> : action);
    await userEvent.tab();
    const tip = document.querySelector<HTMLElement>(".table-action-tooltip")!;
    expect(tip).toBeTruthy();
    expect(tip.parentElement).toBe(
      modal ? screen.getByRole("dialog") : document.body,
    );
    const left = parseFloat(tip.style.left);
    const tipWidth = Math.min(240, parseFloat(tip.style.maxWidth));
    expect(left).toBeGreaterThanOrEqual(modal ? 24 : 8);
    expect(left + tipWidth).toBeLessThanOrEqual(width - (modal ? 24 : 8));
    expect(parseFloat(tip.style.top)).toBeGreaterThanOrEqual(8);
  },
);
it("acciones solo icono conservan nombre accesible, tooltip y foco; leyenda visible separada", async () => {
  const click = vi.fn();
  render(
    <MemoryRouter>
      <TableIconAction
        icon="eye"
        label="Consultar persona"
        tone="view"
        onClick={click}
      />
      <TableIconAction
        icon="edit"
        label="Abrir editor"
        tone="edit"
        to="/editor"
      />
      <TableActionLegend
        items={[{ icon: "eye", label: "Consultar", tone: "view" }]}
      />
    </MemoryRouter>,
  );
  const button = screen.getByRole("button", { name: "Consultar persona" });
  expect(button.textContent).toBe("");
  expect(button.getAttribute("title")).toBe("Consultar persona");
  expect(button.getAttribute("data-tooltip")).toBe("Consultar persona");
  await userEvent.tab();
  expect(document.activeElement).toBe(button);
  await userEvent.keyboard("{Enter}");
  expect(click).toHaveBeenCalledTimes(1);
  expect(
    screen.getByRole("list", { name: "Leyenda de acciones" }).textContent,
  ).toContain("Consultar");
  expect(screen.getByRole("link", { name: "Abrir editor" }).textContent).toBe(
    "",
  );
});
