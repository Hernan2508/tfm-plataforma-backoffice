// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MasterPendingDialog } from "./pendingMasterChanges";
afterEach(cleanup);
it("espera el guardado confirmado antes de continuar una sola vez", async () => {
  let finish!: (ok: boolean) => void;
  const save = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  const next = vi.fn();
  render(
    <MasterPendingDialog
      actions={{
        current: { save, discard: vi.fn(), canSave: true, canDiscard: true },
      }}
      onStay={vi.fn()}
      onContinue={next}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Guardar y continuar" }));
  fireEvent.click(screen.getByRole("button", { name: "Guardar y continuar" }));
  expect(save).toHaveBeenCalledTimes(1);
  expect(next).not.toHaveBeenCalled();
  await act(async () => finish(true));
  expect(next).toHaveBeenCalledTimes(1);
});
it.each([false, new Error("409 sintético")])(
  "retiene la transición ante guardado fallido o incierto (%s)",
  async (outcome) => {
    const save = vi.fn(async () => {
      if (outcome instanceof Error) throw outcome;
      return outcome;
    });
    const next = vi.fn();
    const discard = vi.fn();
    const stay = vi.fn();
    render(
      <MasterPendingDialog
        actions={{
          current: { save, discard, canSave: true, canDiscard: true },
        }}
        onStay={stay}
        onContinue={next}
      />,
    );
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Guardar y continuar" }),
      ),
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "Los cambios permanecen",
    );
    expect(next).not.toHaveBeenCalled();
    expect(discard).not.toHaveBeenCalled();
    expect(
      (
        screen.getByRole("button", {
          name: "Guardar y continuar",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Continuar editando" }));
    expect(stay).toHaveBeenCalledTimes(1);
  },
);
