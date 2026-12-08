// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AuditPage } from "./AuditPage";
import { auditApi } from "./api";
import type { ActivitySummary } from "./model";
import type { Me, AuditEvent } from "../../shared/api/accessClient";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("filtra listado y resumen con el mismo rango, conserva resultados neutros y no recalcula totales al paginar", async () => {
  const me = {
    user: { id: "actor", scope_id: "a" },
    capabilities: [
      { capability: "audit.read", scope_id: "a", resource_id: null },
    ],
  } as Me;
  const event: AuditEvent = {
    id: "evento",
    actor_id: "actor",
    account_id: "persona",
    action: "accion.futura",
    outcome: "resultado.futuro",
    details: {},
    occurred_at: "2026-10-13T18:00:00Z",
    operation_id: null,
    correlation_id: "referencia",
    actor_display_name: "Actor sintético",
    account_display_name: "Persona sintética",
  };
  const summary: ActivitySummary = {
    total: 100,
    period: {
      since: "2026-10-07T05:00:00Z",
      until: "2026-10-14T05:00:00Z",
      time_zone: "America/Lima",
    },
    by_day: [{ date: "2026-10-13", count: 100 }],
    by_action: [{ action: "accion.futura", count: 100 }],
    by_outcome: [{ outcome: "resultado.futuro", count: 100 }],
    by_actor: [
      { actor_id: "actor", actor_display_name: "Actor sintético", count: 100 },
    ],
    actors_truncated: true,
  };
  const list = vi.spyOn(auditApi, "events").mockResolvedValue({
    count: 100,
    next: "?page=2",
    previous: null,
    results: [event],
  });
  const totals = vi.spyOn(auditApi, "summary").mockResolvedValue(summary);
  render(<AuditPage me={me} />);
  await screen.findByRole("button", { name: /Otros resultados: 100/ });
  await userEvent.click(
    screen.getByRole("button", { name: /Otros resultados: 100/ }),
  );
  await userEvent.selectOptions(
    screen.getByLabelText("Resultado adicional"),
    "resultado.futuro",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Aplicar resultado" }),
  );
  await waitFor(() => expect(totals).toHaveBeenCalledTimes(2));
  const params = new URLSearchParams(list.mock.calls.at(-1)![0]);
  params.delete("page");
  expect(params.toString()).toBe(
    new URLSearchParams(totals.mock.calls.at(-1)![0]).toString(),
  );
  expect(params.get("outcome")).toBe("resultado.futuro");
  await userEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
  expect(totals).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/hasta 10 personas/)).toBeTruthy();
  await userEvent.click(screen.getByText("Ver detalle"));
  expect(screen.getByText("resultado.futuro")).toBeTruthy();
  expect(screen.getAllByText("Otro resultado").length).toBeGreaterThan(0);
});
