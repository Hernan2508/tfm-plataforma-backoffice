// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  defaultLayout,
  cleanLayout,
  cleanFilters,
  effectivePins,
  preferenceKey,
  readViews,
  writeViews,
} from "./sheetPreferences";
import { syntheticDraft } from "./testFixtures";
const fields = syntheticDraft.schema.fields;
const identity = {
  userId: "synthetic-user",
  masterId: "synthetic-master",
  schemaId: "synthetic-schema",
  authorization: "read",
  context: "session-one",
};
afterEach(() => localStorage.clear());
it("limita anchos y sanea orden, campos retirados, claves y filtros", () => {
  const clean = cleanLayout(
    {
      order: [fields[1].id, "unknown", fields[1].id],
      hidden: [fields[0].id, fields[1].id],
      pinned: ["unknown", fields[1].id],
      widths: { [fields[0].id]: 9999, [fields[1].id]: 1 },
      density: "compact",
    },
    fields,
  );
  expect(clean.order).toEqual([fields[1].id, fields[0].id, fields[2].id]);
  expect(clean.hidden).toEqual([fields[1].id]);
  expect(clean.widths).toEqual({ [fields[0].id]: 640, [fields[1].id]: 180 });
  expect(
    cleanFilters(
      { unknown: "x", [fields[0].id]: " a ", [fields[1].id]: "x".repeat(151) },
      fields,
    ),
  ).toEqual({ [fields[0].id]: "a" });
});
it("fija solo la primera clave y suspende pines sin borrar preferencias en 320", () => {
  const layout = defaultLayout(fields);
  expect(layout.pinned).toEqual([fields[0].id]);
  layout.pinned = fields.map((field) => field.id);
  expect(effectivePins(layout, fields, 320)).toEqual([]);
  expect(layout.pinned).toHaveLength(3);
  expect(effectivePins(layout, fields, 700)).toHaveLength(2);
});
it("guarda solo preferencias explícitas y aísla cuenta, maestra, estructura y permisos", () => {
  const view = {
    name: "Vista sintética",
    layout: defaultLayout(fields),
    filters: { [fields[1].id]: "criterio sintético" },
  };
  expect(readViews(identity, fields)).toEqual([]);
  expect(localStorage.length).toBe(0);
  writeViews(identity, fields, [view]);
  expect(readViews({ ...identity, context: "otra-sesión" }, fields)).toEqual([
    view,
  ]);
  expect(readViews({ ...identity, userId: "otra-cuenta" }, fields)).toEqual([]);
  expect(readViews({ ...identity, masterId: "otra-maestra" }, fields)).toEqual(
    [],
  );
  expect(
    readViews({ ...identity, schemaId: "otra-estructura" }, fields),
  ).toEqual([]);
  const stored = localStorage.getItem(preferenceKey(identity))!;
  expect(stored).not.toContain("authorization");
  expect(stored).not.toContain("rows");
  expect(stored).not.toContain("token");
  const discarded = vi.fn();
  expect(
    readViews({ ...identity, authorization: "revoked" }, fields, discarded),
  ).toEqual([]);
  expect(discarded).toHaveBeenCalledOnce();
  expect(localStorage.getItem(preferenceKey(identity))).toBeNull();
});
it("descarta vistas cuando la estructura cambia conservando su identificador", () => {
  writeViews(identity, fields, [
    { name: "Vista", layout: defaultLayout(fields), filters: {} },
  ]);
  const discarded = vi.fn();
  expect(
    readViews(
      identity,
      fields.map((field, index) => ({ ...field, retired: index === 1 })),
      discarded,
    ),
  ).toEqual([]);
  expect(discarded).toHaveBeenCalledOnce();
});
