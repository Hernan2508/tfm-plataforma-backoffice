import type { GridField } from "./gridTypes";
import type { ColumnFilters } from "./MasterColumnFilters";
import {
  cleanValueFilters,
  validateMasterQuery,
  type ValueFilters,
  type RowsSort,
} from "./queryLimits";
export const MIN_COLUMN_WIDTH = 180;
export const MAX_COLUMN_WIDTH = 640;
export type SheetLayout = {
  hidden: string[];
  order: string[];
  widths: Record<string, number>;
  pinned: string[];
  density: "comfortable" | "compact";
};
export type SheetIdentity = {
  userId: string;
  masterId: string;
  schemaId: string;
  authorization: string;
  context: string;
};
export type SheetView = {
  name: string;
  layout: SheetLayout;
  filters: ColumnFilters;
  valueFilters?: ValueFilters;
  sort?: RowsSort;
};
export function defaultLayout(fields: GridField[]): SheetLayout {
  const active = fields.filter((field) => !field.retired);
  const first = active.find((field) => field.is_key) ?? active[0];
  return {
    hidden: [],
    order: first
      ? [
          first.id,
          ...active
            .filter((field) => field.id !== first.id)
            .map((field) => field.id),
        ]
      : [],
    widths: {},
    pinned: first ? [first.id] : [],
    density: "comfortable",
  };
}
export function effectivePins(
  layout: SheetLayout,
  columns: GridField[],
  containerWidth: number,
) {
  let budget = Math.max(0, containerWidth - 58 - MIN_COLUMN_WIDTH);
  return columns.flatMap((field) => {
    const width = layout.widths[field.id] ?? 220;
    if (!layout.pinned.includes(field.id) || width > budget) return [];
    budget -= width;
    return [field.id];
  });
}
export function cleanLayout(raw: unknown, fields: GridField[]): SheetLayout {
  const base = defaultLayout(fields);
  if (!raw || typeof raw !== "object") return base;
  const value = raw as Partial<SheetLayout>;
  const valid = new Set(base.order);
  const ids = (items: unknown) =>
    Array.isArray(items)
      ? [
          ...new Set(
            items.filter(
              (id): id is string => typeof id === "string" && valid.has(id),
            ),
          ),
        ]
      : [];
  const first =
    fields.find((field) => !field.retired && field.is_key)?.id ?? base.order[0];
  const order = ids(value.order);
  const widths: Record<string, number> = {};
  if (value.widths && typeof value.widths === "object")
    for (const id of base.order) {
      const width = value.widths[id];
      if (typeof width === "number" && Number.isFinite(width))
        widths[id] = Math.max(
          MIN_COLUMN_WIDTH,
          Math.min(MAX_COLUMN_WIDTH, Math.round(width)),
        );
    }
  return {
    hidden: ids(value.hidden).filter((id) => id !== first),
    order: [...order, ...base.order.filter((id) => !order.includes(id))],
    pinned: ids(value.pinned),
    widths,
    density: value.density === "compact" ? "compact" : "comfortable",
  };
}
export function cleanFilters(raw: unknown, fields: GridField[]): ColumnFilters {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const ids = new Set(
    fields.filter((field) => !field.retired).map((field) => field.id),
  );
  const result: ColumnFilters = {};
  for (const [id, text] of Object.entries(raw).slice(0, 20))
    if (
      ids.has(id) &&
      typeof text === "string" &&
      text.trim() &&
      text.length <= 150
    )
      result[id] = text.trim();
  return new TextEncoder().encode(JSON.stringify(result)).length <= 8192
    ? result
    : {};
}
function stamp(value: string) {
  // Compatibility marker only; authorization is always enforced by the API.
  let hash = 2166136261;
  for (const char of value)
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(16);
}
export function preferenceKey(identity: SheetIdentity) {
  return `masters.sheet.v1:${encodeURIComponent(identity.userId)}:${encodeURIComponent(identity.masterId)}:${encodeURIComponent(identity.schemaId)}`;
}
function signature(identity: SheetIdentity, fields: GridField[]) {
  return JSON.stringify([
    stamp(identity.authorization),
    fields.map((field) => [
      field.id,
      field.retired,
      field.source_name,
      field.is_key,
    ]),
  ]);
}
export function readViews(
  identity: SheetIdentity,
  fields: GridField[],
  onDiscard?: () => void,
): SheetView[] {
  const key = preferenceKey(identity);
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!raw || typeof raw !== "object") return [];
    const entry = raw as { signature?: unknown; views?: unknown };
    if (
      entry.signature !== signature(identity, fields) ||
      !Array.isArray(entry.views)
    ) {
      localStorage.removeItem(key);
      onDiscard?.();
      return [];
    }
    return entry.views.slice(0, 12).flatMap((item): SheetView[] => {
      if (
        !item ||
        typeof item !== "object" ||
        typeof item.name !== "string" ||
        !item.name.trim() ||
        item.name.length > 60
      )
        return [];
      const allowed = new Set(
        fields.filter((field) => !field.retired).map((field) => field.id),
      );
      const valueFilters = cleanValueFilters(item.valueFilters, allowed);
      const sort = item.sort;
      if (
        !valueFilters ||
        (sort &&
          (!allowed.has(sort.field_id) ||
            !["asc", "desc"].includes(sort.direction) ||
            !["first", "last"].includes(sort.nulls) ||
            Object.keys(sort).some(
              (key) => !["field_id", "direction", "nulls"].includes(key),
            )))
      ) {
        onDiscard?.();
        return [];
      }
      try {
        validateMasterQuery({
          column_filters: cleanFilters(item.filters, fields),
          column_filters_v2: { version: 2, columns: valueFilters },
          sort,
        });
      } catch {
        onDiscard?.();
        return [];
      }
      return [
        {
          name: item.name.trim(),
          layout: cleanLayout(item.layout, fields),
          filters: cleanFilters(item.filters, fields),
          ...(Object.keys(valueFilters).length ? { valueFilters } : {}),
          ...(sort ? { sort } : {}),
        },
      ];
    });
  } catch {
    try {
      localStorage.removeItem(key);
    } catch {
      /* Storage may be unavailable. */
    }
    onDiscard?.();
    return [];
  }
}
export function writeViews(
  identity: SheetIdentity,
  fields: GridField[],
  views: SheetView[],
) {
  localStorage.setItem(
    preferenceKey(identity),
    JSON.stringify({
      signature: signature(identity, fields),
      views: views.slice(0, 12).map((view) => ({
        name: view.name.trim().slice(0, 60),
        layout: cleanLayout(view.layout, fields),
        filters: cleanFilters(view.filters, fields),
        ...(view.valueFilters ? { valueFilters: view.valueFilters } : {}),
        ...(view.sort ? { sort: view.sort } : {}),
      })),
    }),
  );
}
