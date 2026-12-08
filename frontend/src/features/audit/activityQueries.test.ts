import { describe, expect, it } from "vitest";
import { activityQuery, explicitPeriod, recentPeriod } from "./activityQueries";
import { actionLabel, outcomeLabel } from "./activityLabels";
const filters = {
  scope_id: "a",
  user_id: "persona",
  search: "Nombre",
  action: "login",
  outcome: "queued",
  from: "2026-10-07",
  to: "2026-10-13",
};
describe("filtros de actividad", () => {
  it("usa calendario de Lima y el mismo periodo explícito en listado y resumen", () => {
    expect(recentPeriod(7, new Date("2026-10-14T02:00:00Z"))).toEqual({
      from: "2026-10-07",
      to: "2026-10-13",
    });
    expect(explicitPeriod(filters.from, filters.to)).toEqual({
      since: "2026-10-07T05:00:00.000Z",
      until: "2026-10-14T05:00:00.000Z",
    });
    const list = new URLSearchParams(activityQuery(filters, 3));
    const summary = new URLSearchParams(activityQuery(filters));
    list.delete("page");
    expect(list.toString()).toBe(summary.toString());
  });
  it.each([
    ["2026-10-13", "2026-10-12"],
    ["2026-09-01", "2026-10-13"],
    ["2026-02-30", "2026-03-01"],
    ["", "2026-10-13"],
  ])("rechaza el rango %s / %s", (from, to) => {
    expect(() => explicitPeriod(from, to)).toThrow();
  });
  it("conserva resultados informativos y presenta códigos desconocidos de forma neutra", () => {
    expect(outcomeLabel("queued")).toBe("En cola");
    expect(outcomeLabel("ignored")).toBe("Sin envío");
    expect(outcomeLabel("nuevo_resultado")).toBe("Otro resultado");
    expect(actionLabel("accion.futura")).toBe("Otra acción");
    expect(actionLabel("uploadProfilePhoto")).toBe("Actualización de foto");
  });
});
