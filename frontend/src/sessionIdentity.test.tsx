// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { App } from "./app/App";
import { authApi } from "./features/auth/api";
import { api, type Me } from "./shared/api/accessClient";
// Controller test: trust/rate limits remain covered by the real activityGate tests.
vi.mock("./features/auth/sessionActivity", () => ({
  activityGate: (send: () => Promise<void>) => () => void send(),
}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it("actividad que adopta otra cuenta retira el formulario privado anterior", async () => {
  const identity = (id: string): Me => ({
    user: {
      id,
      display_name: id,
      email: id + "@tfm.test",
      scope_id: "a",
      status: "active",
      created_at: "",
      updated_at: "",
    },
    capabilities: [],
    configuration: {
      sections: ["profile", "security", "own_permissions"],
      contexts: [],
      permission_groups: [],
    },
    session: {
      idle_expires_at: new Date(Date.now() + 60_000).toISOString(),
      absolute_expires_at: new Date(Date.now() + 120_000).toISOString(),
    },
  });
  history.replaceState(null, "", "/security");
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(authApi, "me")
    .mockResolvedValueOnce(identity("A"))
    .mockResolvedValue(identity("B"));
  vi.spyOn(authApi, "activity").mockResolvedValue(undefined);
  render(<App />);
  const previous = await screen.findByLabelText("Contraseña actual");
  fireEvent.change(previous, { target: { value: "valor sintético privado" } });
  fireEvent.keyDown(document, { key: "Tab" });
  await screen.findByRole("button", { name: "Menú de B" });
  expect(screen.getByLabelText("Contraseña actual")).not.toBe(previous);
  expect(
    (screen.getByLabelText("Contraseña actual") as HTMLInputElement).value,
  ).toBe("");
});
