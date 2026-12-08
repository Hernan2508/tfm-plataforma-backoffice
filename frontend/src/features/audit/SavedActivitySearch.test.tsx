// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AuditPage } from "./AuditPage";
import { auditApi } from "./api";
import type { ActivitySummary } from "./model";
import type { Me } from "../../shared/api/accessClient";
import { cleanActivitySearch } from "./savedActivitySearch";
const userId = "10000000-0000-4000-8000-000000000001";
const me = {
  user: { id: "synthetic-owner", scope_id: "scope-a" },
  capabilities: [
    { capability: "audit.read", scope_id: "scope-a", resource_id: null },
  ],
} as Me;
const summary: ActivitySummary = {
  total: 0,
  period: {
    since: "2026-10-01T05:00:00Z",
    until: "2026-10-08T05:00:00Z",
    time_zone: "America/Lima",
  },
  by_day: [],
  by_action: [],
  by_outcome: [],
  by_actor: [],
  actors_truncated: false,
};
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});
it("recupera persona por UUID aunque el resumen vigente esté vacío; solo API autorizado de actividad", async () => {
  const totals = vi
    .spyOn(auditApi, "summary")
    .mockResolvedValueOnce({
      ...summary,
      by_actor: [
        {
          actor_id: userId,
          actor_display_name: "Persona sintética visible",
          count: 1,
        },
      ],
    })
    .mockResolvedValue(summary);
  const list = vi
    .spyOn(auditApi, "events")
    .mockResolvedValue({ count: 0, next: null, previous: null, results: [] });
  render(<AuditPage me={me} />);
  await screen.findByRole("option", { name: "Persona sintética visible" });
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Persona del resumen" }),
    userId,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Aplicar filtros" }),
  );
  await waitFor(() => expect(totals).toHaveBeenCalledTimes(2));
  await userEvent.click(screen.getByText(/Búsquedas guardadas/));
  await userEvent.type(
    screen.getByRole("textbox", { name: "Nombre de búsqueda" }),
    "Persona guardada",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar búsqueda" }),
  );
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Persona del resumen" }),
    "",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Aplicar filtros" }),
  );
  await waitFor(() =>
    expect(new URLSearchParams(list.mock.lastCall?.[0]).has("user_id")).toBe(
      false,
    ),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Recuperar Persona guardada" }),
  );
  await waitFor(() =>
    expect(new URLSearchParams(list.mock.lastCall?.[0]).get("user_id")).toBe(
      userId,
    ),
  );
  expect(JSON.stringify(localStorage)).not.toContain(
    "Persona sintética visible",
  );
  expect(
    screen.getByRole("option", { name: "Persona seleccionada" }),
  ).toBeTruthy();
});
it("rechaza área ajena y periodo inválido sin transformar una búsqueda en consulta amplia", () => {
  const criteria = {
    scope_id: "scope-a",
    user_id: userId,
    search: "",
    action: "",
    outcome: "",
    from: "2026-10-01",
    to: "2026-10-07",
  };
  expect(cleanActivitySearch(criteria, me)).toEqual(criteria);
  expect(
    cleanActivitySearch({ ...criteria, scope_id: "foreign" }, me),
  ).toBeNull();
  expect(cleanActivitySearch({ ...criteria, to: "2026-12-01" }, me)).toBeNull();
  expect(
    cleanActivitySearch({ ...criteria, user_id: "not-a-uuid" }, me),
  ).toBeNull();
});
