// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AuditPage } from "./AuditPage";
import { auditApi } from "./api";
import { api, type AuditEvent, type Me } from "../../shared/api/accessClient";
import type { ActivitySummary } from "./model";
const event: AuditEvent = {
  id: "event-1",
  actor_id: "actor-id",
  account_id: "target-id",
  action: "updateUser",
  outcome: "success",
  details: {},
  occurred_at: "2026-10-15T12:00:00Z",
  operation_id: null,
  correlation_id: "correlation-id",
  actor_display_name: "Actor sintético",
  account_display_name: "Destinatario sintético",
};
const me = {
  user: { id: "reader", scope_id: "a" },
  capabilities: [
    { id: "read", capability: "audit.read", scope_id: "a", resource_id: null },
  ],
} as Me;
const summary: ActivitySummary = {
  total: 1,
  period: {
    since: "2026-10-14T05:00:00Z",
    until: "2026-10-16T05:00:00Z",
    time_zone: "America/Lima",
  },
  by_day: [],
  by_action: [],
  by_outcome: [{ outcome: "success", count: 1 }],
  by_actor: [],
  actors_truncated: false,
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
function setup() {
  const data = { count: 1, next: null, previous: null, results: [event] };
  const read = vi.spyOn(auditApi, "events").mockResolvedValue(data);
  const totals = vi.spyOn(auditApi, "summary").mockResolvedValue(summary);
  const view = render(<AuditPage me={me} />);
  return { ...view, read, totals, data };
}
it("abre el evento autorizado sin otra consulta, conserva tabla/scroll y restaura foco con Escape", async () => {
  const { read, totals } = setup();
  const trigger = await screen.findByRole("button", {
    name: "Ver detalle de Actualización de usuario",
  });
  const table = screen.getByRole("table");
  const row = within(table).getByRole("row", { name: /Actor sintético/ });
  expect(within(row).queryByText("Destinatario sintético")).toBeNull();
  const frame = table.closest<HTMLElement>(".activity-record-body")!;
  frame.scrollTop = 80;
  await userEvent.click(trigger);
  const modal = screen.getByRole("dialog", { name: "Detalle de actividad" });
  expect(within(modal).getByText("Actor sintético")).toBeTruthy();
  expect(within(modal).getByText("Destinatario sintético")).toBeTruthy();
  expect(
    within(modal).getByText("correlation-id").closest("details")?.open,
  ).toBe(false);
  expect(document.activeElement).toBe(
    within(modal).getByRole("button", { name: "Cerrar detalle de actividad" }),
  );
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  expect(document.activeElement).toBe(
    within(modal).getByRole("button", { name: "Cerrar" }),
  );
  await userEvent.keyboard("{Tab}");
  expect(document.activeElement).toBe(
    within(modal).getByRole("button", { name: "Cerrar detalle de actividad" }),
  );
  fireEvent(modal, new Event("cancel", { bubbles: false, cancelable: true }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(screen.getByRole("table")).toBe(table);
  expect(frame.scrollTop).toBe(80);
  expect(read).toHaveBeenCalledOnce();
  expect(totals).toHaveBeenCalledOnce();
});
it.each(["actor", "authorization", "filter", "missing"])(
  "retira el evento al cambiar %s sin resucitar el detalle",
  async (change) => {
    const { rerender, data, read } = setup();
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Ver detalle de Actualización de usuario",
      }),
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    read.mockImplementation(() => new Promise(() => {}));
    if (change === "actor")
      rerender(<AuditPage me={{ ...me, user: { ...me.user, id: "other" } }} />);
    if (change === "authorization")
      rerender(<AuditPage me={{ ...me, capabilities: [] }} />);
    if (change === "missing") {
      data.results = [];
      rerender(<AuditPage me={me} />);
    }
    if (change === "filter") {
      const search = screen.getByLabelText("Buscar persona por nombre");
      fireEvent.change(search, { target: { value: "consulta nueva" } });
      await act(async () => {
        fireEvent.submit(search.closest("form")!);
      });
    }
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    if (change === "actor") {
      rerender(<AuditPage me={me} />);
      expect(screen.queryByRole("dialog")).toBeNull();
    }
  },
);
it("cierra con backdrop y conserva la consulta", async () => {
  const { read } = setup();
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Ver detalle de Actualización de usuario",
    }),
  );
  fireEvent.click(screen.getByRole("dialog"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(read).toHaveBeenCalledOnce();
});
