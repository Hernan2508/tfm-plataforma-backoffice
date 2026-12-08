// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ActivitySummary } from "./ActivitySummary";
import type { ActivitySummary as Summary } from "./model";
afterEach(cleanup);
it("muestra seis acciones por frecuencia, permite ver todas y conserva el código al filtrar", async () => {
  const actions = [
    "login",
    "logout",
    "profile.update",
    "account.create",
    "capability.grant",
    "capability.revoke",
    "profile.photo.update",
    "profile.photo.delete",
  ].map((action, index) => ({ action, count: index + 1 }));
  const summary: Summary = {
    total: 36,
    period: {
      since: "2026-10-13T05:00:00Z",
      until: "2026-10-14T05:00:00Z",
      time_zone: "America/Lima",
    },
    by_day: [{ date: "2026-10-13", count: 36 }],
    by_action: actions,
    by_outcome: [{ outcome: "success", count: 36 }],
    by_actor: [],
    actors_truncated: false,
  };
  const onAction = vi.fn();
  const { container } = render(
    <ActivitySummary
      summary={summary}
      selectedOutcome=""
      onOutcome={vi.fn()}
      onAction={onAction}
      onDay={vi.fn()}
    />,
  );
  expect(
    container.querySelectorAll(".activity-action-list button"),
  ).toHaveLength(6);
  await userEvent.click(
    container.querySelector(".activity-action-list button")!,
  );
  expect(onAction).toHaveBeenCalledWith("profile.photo.delete");
  const toggle = screen.getByRole("button", { name: "Ver todas las acciones" });
  await userEvent.click(toggle);
  expect(
    container.querySelectorAll(".activity-action-list button"),
  ).toHaveLength(8);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(toggle);
  await userEvent.click(screen.getByRole("button", { name: "Ver menos" }));
  expect(
    container.querySelectorAll(".activity-action-list button"),
  ).toHaveLength(6);
  expect(actions[0].action).toBe("login");
});
it("muestra nuevos cambios de organización y archivo con etiquetas humanas", async () => {
  const actions = [
    ["membership.change", "Cambio de área y rol"],
    ["account.access.change", "Accesos del usuario actualizados"],
    ["account.archive", "Usuario retirado del listado"],
    ["getUserAccessManagement", "Consulta de gestión de acceso"],
    ["previewUserAccessManagement", "Revisión de cambios de acceso"],
    ["confirmUserAccessManagement", "Confirmación de cambios de acceso"],
    ["archiveUser", "Retirada del usuario del listado"],
  ];
  const selected = vi.fn();
  const summary: Summary = {
    total: 7,
    period: {
      since: "2026-10-13T05:00:00Z",
      until: "2026-10-14T05:00:00Z",
      time_zone: "America/Lima",
    },
    by_day: [],
    by_action: actions.map(([action]) => ({ action, count: 1 })),
    by_actor: [],
    actors_truncated: false,
    by_outcome: [],
  };
  render(
    <ActivitySummary
      summary={summary}
      selectedOutcome=""
      onOutcome={vi.fn()}
      onAction={selected}
      onDay={vi.fn()}
    />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: /Ver todas las acciones/ }),
  );
  for (const [code, title] of actions) {
    await userEvent.click(screen.getByRole("button", { name: `${title}1` }));
    expect(selected).toHaveBeenLastCalledWith(code);
  }
});
