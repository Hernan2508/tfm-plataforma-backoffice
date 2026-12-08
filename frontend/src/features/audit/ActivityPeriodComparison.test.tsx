// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ActivityPeriodComparison } from "./ActivityPeriodComparison";
import { auditApi } from "./api";
import type { ActivitySummary } from "./model";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("consulta dos resúmenes solo al confirmar y conserva alcance y filtros sin descargar registros", async () => {
  const base: ActivitySummary = {
    total: 10,
    period: { since: "", until: "", time_zone: "America/Lima" },
    by_action: [],
    by_day: [],
    by_actor: [],
    actors_truncated: false,
    by_outcome: [{ outcome: "success", count: 10 }],
  };
  const summary = vi
    .spyOn(auditApi, "summary")
    .mockResolvedValueOnce(base)
    .mockResolvedValueOnce({
      ...base,
      total: 15,
      by_outcome: [{ outcome: "success", count: 15 }],
    });
  const events = vi.spyOn(auditApi, "events");
  render(
    <ActivityPeriodComparison
      filters={{
        from: "2026-10-01",
        to: "2026-10-07",
        scope_id: "authorized",
        user_id: "",
        search: "criterio",
        action: "",
        outcome: "",
      }}
    />,
  );
  expect(summary).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Comparar dos periodos" }),
  );
  fireEvent.change(screen.getByLabelText("Inicio del periodo B"), {
    target: { value: "2026-10-08" },
  });
  fireEvent.change(screen.getByLabelText("Fin del periodo B"), {
    target: { value: "2026-10-14" },
  });
  await userEvent.click(
    screen.getByRole("button", { name: "Comparar resúmenes" }),
  );
  await screen.findByRole("table");
  expect(summary).toHaveBeenCalledTimes(2);
  expect(
    summary.mock.calls.every(
      ([query]) =>
        query?.includes("scope_id=authorized") &&
        query.includes("search=criterio"),
    ),
  ).toBe(true);
  expect(summary.mock.calls[1][0]).toContain("2026-10-08");
  expect(events).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Fin del periodo B"), {
    target: { value: "2026-12-14" },
  });
  await userEvent.click(
    screen.getByRole("button", { name: "Comparar resúmenes" }),
  );
  expect(screen.getByRole("alert").textContent).toMatch(/31 días/);
  expect(summary).toHaveBeenCalledTimes(2);
});
