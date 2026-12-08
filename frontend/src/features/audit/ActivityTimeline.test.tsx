// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ActivityTimeline } from "./ActivityTimeline";
import type { AuditEvent } from "../../shared/api/accessClient";
afterEach(cleanup);
it("agrupa solo operation_id del servidor y mantiene separado el legado aunque comparta correlación", async () => {
  const event: AuditEvent = {
    id: "a",
    action: "updateUser",
    outcome: "success",
    occurred_at: "2026-10-18T15:00:00Z",
    operation_id: "server-operation-a",
    correlation_id: "client-correlation",
    actor_id: null,
    account_id: null,
    actor_display_name: null,
    account_display_name: null,
    details: {},
  };
  const events = [
    event,
    { ...event, id: "b" },
    { ...event, id: "c", operation_id: null },
    { ...event, id: "d", operation_id: null },
  ];
  const onDetail = vi.fn();
  const view = render(
    <ActivityTimeline
      events={events}
      grouped
      updating={false}
      onDetail={onDetail}
    />,
  );
  expect(view.container.querySelectorAll("li")).toHaveLength(3);
  expect(screen.getByText(/2 registros cargados/)).toBeTruthy();
  await userEvent.click(
    screen.getAllByRole("button", { name: /Ver detalle/ })[1],
  );
  expect(onDetail).toHaveBeenCalledWith(events[1]);
  view.rerender(
    <ActivityTimeline
      events={events}
      grouped={false}
      updating
      onDetail={onDetail}
    />,
  );
  expect(view.container.querySelectorAll("li")).toHaveLength(4);
  expect(
    screen
      .getAllByRole("button")
      .every((button) => (button as HTMLButtonElement).disabled),
  ).toBe(true);
});
