// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { App } from "./app/App";
import { authApi } from "./features/auth/api";
import { api, type Me } from "./shared/api/accessClient";
import type { SwaggerResponse } from "./features/docs/docsTransport";
vi.mock("./features/docs/SwaggerViewer", () => ({
  SwaggerViewer: ({
    onResponse,
  }: {
    onResponse: (r: SwaggerResponse) => Promise<void>;
  }) => {
    const [result, setResult] = useState("");
    return (
      <>
        <input
          aria-label="Resultado anterior"
          value={result}
          onChange={(e) => setResult(e.target.value)}
        />
        <button
          onClick={() =>
            void onResponse({ url: "/api/v1/auth/login", status: 200 })
          }
        >
          Login sintético del visor
        </button>
      </>
    );
  },
}));
vi.mock("./features/docs/docsTransport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./features/docs/docsTransport")>()),
  loadSchema: vi.fn().mockResolvedValue({
    openapi: "3.1.0",
    info: { title: "Prueba", version: "1" },
    paths: {},
  }),
}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it("el login de Swagger cambia identidad y destruye los resultados del visor anterior", async () => {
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
  history.replaceState(null, "", "/docs");
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(authApi, "me")
    .mockResolvedValueOnce(identity("cuenta-a"))
    .mockResolvedValue(identity("cuenta-b"));
  vi.spyOn(authApi, "activity").mockResolvedValue(undefined);
  vi.spyOn(api, "renewCsrf").mockResolvedValue(undefined);
  render(<App />);
  const previous = await screen.findByLabelText("Resultado anterior");
  fireEvent.change(previous, {
    target: { value: "resultado privado anterior" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Login sintético del visor" }),
  );
  await screen.findByText("Sesión activa: cuenta-b");
  await waitFor(() =>
    expect(screen.getByLabelText("Resultado anterior")).not.toBe(previous),
  );
  expect(
    (screen.getByLabelText("Resultado anterior") as HTMLInputElement).value,
  ).toBe("");
});
