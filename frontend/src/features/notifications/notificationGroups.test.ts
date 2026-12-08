import { expect, it } from "vitest";
import { notificationGroups, notificationTime } from "./notificationGroups";
it("agrupa Hoy/Ayer/Anteriores por Lima incluso alrededor de medianoche UTC", () => {
  const items = [
    { id: "today", created_at: "2026-10-18T05:01:00Z" },
    { id: "yesterday", created_at: "2026-10-18T04:59:00Z" },
    { id: "older", created_at: "2026-10-16T18:00:00Z" },
  ];
  const groups = notificationGroups(items, new Date("2026-10-18T05:02:00Z"));
  expect(
    groups.map((group) => [group.label, group.items.map((item) => item.id)]),
  ).toEqual([
    ["Hoy", ["today"]],
    ["Ayer", ["yesterday"]],
    ["Anteriores", ["older"]],
  ]);
  expect(notificationTime("2026-10-18T04:59:00Z")).toContain("17");
});
it("fechas inválidas no rompen la bandeja ni inventan un timestamp", () => {
  expect(
    notificationGroups(
      [{ created_at: "invalid" }],
      new Date("2026-10-18T05:02:00Z"),
    )[0].label,
  ).toBe("Anteriores");
  expect(notificationTime("invalid")).toBe("Fecha no disponible");
});
