// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AuditPage } from "./AuditPage";
import { auditApi } from "./api";
import type { ActivitySummary } from "./model";
import type { Me } from "../../shared/api/accessClient";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("mantiene tarjetas y foco al cargar, permite volver/resetear y retira datos al cambiar actor", async () => {
  const me = {
    user: { id: "actor-a", scope_id: "a" },
    capabilities: [
      { capability: "audit.read", scope_id: "a", resource_id: null },
    ],
  } as Me;
  const summary: ActivitySummary = {
    total: 5,
    period: {
      since: "2026-10-14T05:00:00Z",
      until: "2026-10-15T05:00:00Z",
      time_zone: "America/Lima",
    },
    by_day: [{ date: "2026-10-14", count: 5 }],
    by_action: [],
    by_outcome: [{ outcome: "success", count: 5 }],
    by_actor: [
      {
        actor_id: "persona-a",
        actor_display_name: "Persona del área anterior",
        count: 5,
      },
    ],
    actors_truncated: false,
  };
  let done!: (value: ActivitySummary) => void;
  const totals = vi
    .spyOn(auditApi, "summary")
    .mockResolvedValueOnce(summary)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          done = resolve;
        }),
    )
    .mockResolvedValue(summary);
  vi.spyOn(auditApi, "events").mockResolvedValue({
    count: 0,
    next: null,
    previous: null,
    results: [],
  });
  const { rerender } = render(<AuditPage me={me} />);
  const completed = await screen.findByRole("button", {
    name: "Completado: 5",
  });
  expect(screen.getByRole("button", { name: "En cola: 0" })).toBeTruthy();
  const group = screen.getByRole("group", { name: "Resultados de actividad" });
  await userEvent.click(completed);
  expect(screen.getByRole("group", { name: "Resultados de actividad" })).toBe(
    group,
  );
  expect(document.activeElement).toBe(completed);
  expect(screen.getByRole("button", { name: "Completado: 5" })).toBe(completed);
  expect(
    screen
      .getByRole("button", { name: "2026-10-145" })
      .closest('[aria-hidden="true"]'),
  ).toBeNull();
  await act(async () => done(summary));
  await screen.findByRole("button", { name: "Completado: 5" });
  await userEvent.click(
    screen.getByRole("button", { name: "Todos los resultados: 5" }),
  );
  await waitFor(() => expect(totals).toHaveBeenCalledTimes(3));
  expect(new URLSearchParams(totals.mock.calls[2][0]).has("outcome")).toBe(
    false,
  );
  await userEvent.click(screen.getByRole("button", { name: "Completado: 5" }));
  await screen.findByRole("button", { name: /Quitar filtro Resultado/ });
  await userEvent.click(
    screen.getByRole("button", { name: /Quitar filtro Resultado/ }),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Restablecer filtros" }),
  );
  await screen.findByRole("option", { name: "Persona del área anterior" });
  rerender(<AuditPage me={{ ...me, user: { ...me.user, id: "actor-b" } }} />);
  expect(screen.queryByText("Persona del área anterior")).toBeNull();
});
