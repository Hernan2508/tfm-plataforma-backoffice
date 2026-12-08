// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MasterGrid } from "./MasterGrid";
import { syntheticDraft } from "./testFixtures";
afterEach(() => {
  cleanup();
  localStorage.clear();
});
it("Enter durante composición mantiene el editor y desactiva corrección automática", async () => {
  const field = syntheticDraft.schema.fields[1];
  const save = vi.fn();
  render(
    <MasterGrid
      fields={[field]}
      rows={[{ id: "row", values: { [field.id]: "Texto" } }]}
      readOnly={false}
      onSaveChanges={save}
    />,
  );
  await userEvent.dblClick(
    screen.getByRole("button", { name: `${field.label}, fila 1: Texto` }),
  );
  const input = screen.getByRole("textbox", {
    name: `Valor de ${field.label}`,
  });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(screen.getByRole("textbox")).toBe(input);
  expect(input.getAttribute("autocapitalize")).toBe("off");
  expect(input.getAttribute("autocorrect")).toBe("off");
  expect(input.getAttribute("spellcheck")).toBe("false");
  expect(save).not.toHaveBeenCalled();
});
it("lector de pantalla distingue nulo de cadena vacía", () => {
  const field = syntheticDraft.schema.fields[1];
  render(
    <MasterGrid
      fields={[field]}
      rows={[
        { id: "null", values: { [field.id]: null } },
        { id: "empty", values: { [field.id]: "" } },
      ]}
      readOnly
    />,
  );
  expect(
    screen.getByRole("button", { name: `${field.label}, fila 1: nulo` }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", {
      name: `${field.label}, fila 2: cadena vacía`,
    }),
  ).toBeTruthy();
});
