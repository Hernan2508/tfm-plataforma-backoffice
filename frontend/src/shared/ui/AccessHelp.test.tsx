// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AccessHelp } from "./AccessHelp";
import { Modal } from "./Modal";
const originalShow = Object.getOwnPropertyDescriptor(
  HTMLDialogElement.prototype,
  "showModal",
);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (originalShow)
    Object.defineProperty(
      HTMLDialogElement.prototype,
      "showModal",
      originalShow,
    );
  else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
});
it("mantiene tooltip fuera del overflow y abre ayuda en dialog modal nativo", async () => {
  const show = vi.fn(function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  });
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value: show,
  });
  const { container } = render(
    <div style={{ overflow: "hidden" }}>
      <AccessHelp />
    </div>,
  );
  const trigger = screen.getByRole("button", {
    name: "Ayuda sobre roles y permisos",
  });
  fireEvent.pointerEnter(trigger);
  expect(container.contains(screen.getByRole("tooltip"))).toBe(false);
  await userEvent.click(trigger);
  const help = screen.getByRole("dialog", {
    name: "Roles, permisos y responsabilidades",
  });
  expect(show).toHaveBeenCalledTimes(1);
  expect(help.parentElement).toBe(document.body);
  expect(
    within(help).getByText(/Las responsabilidades no otorgan permisos/),
  ).toBeTruthy();
  await userEvent.click(
    within(help).getByRole("button", { name: "Entendido" }),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});
it("aísla Tab, Escape y cancelación del padre y conserva borrador y scroll", async () => {
  const close = vi.fn();
  render(
    <Modal title="Usuario" icon="users" onClose={close}>
      <input aria-label="Borrador" defaultValue="Sin guardar" />
      <AccessHelp inline />
    </Modal>,
  );
  const parent = screen.getByRole("dialog", { name: "Usuario" });
  const body = parent.querySelector(".modal-body")!;
  body.scrollTop = 180;
  const trigger = within(parent).getByRole("button", {
    name: "Ayuda sobre roles y permisos",
  });
  await userEvent.click(trigger);
  const help = screen.getByRole("dialog", {
    name: "Roles, permisos y responsabilidades",
  });
  expect(parent.contains(help)).toBe(false);
  expect(screen.getAllByRole("dialog")).toHaveLength(2);
  const understood = within(help).getByRole("button", { name: "Entendido" });
  understood.focus();
  await userEvent.tab();
  expect(document.activeElement).toBe(
    within(help).getByRole("button", { name: "Cerrar ayuda" }),
  );
  await userEvent.keyboard("{Escape}");
  expect(
    screen.queryByRole("dialog", {
      name: "Roles, permisos y responsabilidades",
    }),
  ).toBeNull();
  expect(close).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(trigger);
  expect(body.scrollTop).toBe(180);
  expect(
    (within(parent).getByLabelText("Borrador") as HTMLInputElement).value,
  ).toBe("Sin guardar");
  await userEvent.click(trigger);
  fireEvent(
    screen.getByRole("dialog", { name: "Roles, permisos y responsabilidades" }),
    new Event("cancel", { bubbles: true, cancelable: true }),
  );
  expect(close).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(trigger);
});
