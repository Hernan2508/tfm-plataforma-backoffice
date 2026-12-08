// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { SessionExpiryNotice } from "./SessionExpiryNotice";
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
it("avisa antes de la fecha real y retira el aviso si el servidor renueva la vigencia", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-18T18:00:00Z"));
  const view = render(
    <SessionExpiryNotice
      session={{
        idle_expires_at: "2026-10-18T18:05:00Z",
        absolute_expires_at: "2026-10-18T20:00:00Z",
      }}
    />,
  );
  expect(screen.queryByRole("status")).toBeNull();
  act(() => vi.advanceTimersByTime(180_000));
  expect(screen.getByRole("status").textContent).toMatch(
    /Guarda tus cambios pendientes/,
  );
  view.rerender(
    <SessionExpiryNotice
      session={{
        idle_expires_at: "2026-10-18T18:20:00Z",
        absolute_expires_at: "2026-10-18T20:00:00Z",
      }}
    />,
  );
  expect(screen.queryByRole("status")).toBeNull();
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});
