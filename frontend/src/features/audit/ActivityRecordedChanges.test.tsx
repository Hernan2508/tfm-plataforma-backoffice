// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ActivityRecordedChanges } from "./ActivityRecordedChanges";
import type { AuditEvent } from "../../shared/api/accessClient";
afterEach(cleanup);
const event: AuditEvent = {
  id: "event",
  actor_id: null,
  account_id: null,
  action: "membership.change",
  outcome: "success",
  occurred_at: "2026-10-18T10:00:00Z",
  correlation_id: "correlation",
  operation_id: null,
  details: {},
};
it("no reconstruye el pasado y solo presenta campos de acceso registrados", () => {
  const view = render(<ActivityRecordedChanges event={event} />);
  expect(screen.getByText("No registrado")).toBeTruthy();
  view.rerender(
    <ActivityRecordedChanges
      event={{
        ...event,
        details: {
          before: { status: "pending", phone: "PRIVATE-PHONE" },
          after: { status: "active", role: null, token: "PRIVATE-TOKEN" },
        },
      }}
    />,
  );
  expect(screen.getByText("Antes: Pendiente")).toBeTruthy();
  expect(screen.getByText("Después: Activa")).toBeTruthy();
  expect(screen.getByText("Antes: No registrado")).toBeTruthy();
  expect(screen.getByText("Después: Sin valor")).toBeTruthy();
  expect(view.container.textContent).not.toMatch(/PRIVATE-PHONE|PRIVATE-TOKEN/);
});
