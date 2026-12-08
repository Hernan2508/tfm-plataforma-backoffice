// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { OwnSecurityHistory } from "./OwnSecurityHistory";
import { profileApi } from "./api";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("conserva el historial y su detalle abierto mientras recarga por una nueva revisión", async () => {
  type History = Awaited<ReturnType<typeof profileApi.securityEvents>>;
  const initial: History = {
    count: 1,
    next: null,
    previous: null,
    results: [
      {
        id: "retained-event",
        action: "login",
        outcome: "success",
        occurred_at: "2026-10-19T10:00:00Z",
      },
    ],
  };
  let complete!: (value: History) => void;
  const read = vi
    .spyOn(profileApi, "securityEvents")
    .mockResolvedValueOnce(initial)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
  const view = render(
    <OwnSecurityHistory
      context="revision-owner"
      timeZone="America/Lima"
      revision={0}
    />,
  );
  const event = await screen.findByText("Inicio de sesión");
  const list = event.closest("ul");
  await userEvent.click(screen.getByText("Referencia del evento"));
  const details = event.closest("li")!.querySelector("details")!;
  view.rerender(
    <OwnSecurityHistory
      context="revision-owner"
      timeZone="America/Lima"
      revision={1}
    />,
  );
  expect(event.isConnected).toBe(true);
  expect(screen.getByText("Inicio de sesión")).toBe(event);
  expect(details.open).toBe(true);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await act(async () =>
    complete({
      ...initial,
      results: [
        ...initial.results,
        {
          ...initial.results[0],
          id: "new-alias-event",
          action: "sessions.alias.update",
        },
      ],
    }),
  );
  await screen.findByText("Cambio de alias de sesión");
  expect(event.closest("ul")).toBe(list);
  expect(details.open).toBe(true);
});
it("consulta historial propio sin parámetros de destinatarios ni audit.read", async () => {
  const read = vi.spyOn(profileApi, "securityEvents").mockResolvedValue({
    count: 1,
    next: null,
    previous: null,
    results: [
      {
        id: "event",
        action: "sessions.alias.update",
        outcome: "success",
        occurred_at: "2026-10-18T10:00:00Z",
      },
    ],
  });
  render(<OwnSecurityHistory context="actor-session" timeZone="UTC" />);
  await screen.findByText("Cambio de alias de sesión");
  expect(read.mock.calls[0][0]).toBe(1);
  expect(screen.getByText(/UTC/)).toBeTruthy();
});
