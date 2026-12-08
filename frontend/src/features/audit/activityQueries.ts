import type { ActivityFilters } from "./model";
const day = 86_400_000;
const localDate = (date: Date) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
export function recentPeriod(days: 7 | 30, now = new Date()) {
  const to = localDate(now);
  const midnight = new Date(`${to}T00:00:00-05:00`);
  return {
    from: localDate(new Date(midnight.getTime() - (days - 1) * day)),
    to,
  };
}
export function explicitPeriod(from: string, to: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to))
    throw new Error("Indica las fechas de inicio y fin.");
  const start = new Date(`${from}T00:00:00-05:00`);
  const last = new Date(`${to}T00:00:00-05:00`);
  if (
    !Number.isFinite(start.getTime()) ||
    !Number.isFinite(last.getTime()) ||
    localDate(start) !== from ||
    localDate(last) !== to
  )
    throw new Error("Indica fechas válidas.");
  const end = new Date(last.getTime() + day);
  if (
    !Number.isFinite(start.getTime()) ||
    !Number.isFinite(end.getTime()) ||
    start >= end ||
    end.getTime() - start.getTime() > 31 * day
  )
    throw new Error(
      "Elige un periodo de hasta 31 días, con la fecha final igual o posterior al inicio.",
    );
  return { since: start.toISOString(), until: end.toISOString() };
}
export function activityQuery(filters: ActivityFilters, page?: number) {
  const period = explicitPeriod(filters.from, filters.to);
  const query = new URLSearchParams(period);
  for (const key of [
    "scope_id",
    "user_id",
    "search",
    "action",
    "outcome",
  ] as const)
    if (filters[key]) query.set(key, filters[key]);
  if (page !== undefined) query.set("page", String(page));
  return "?" + query;
}
