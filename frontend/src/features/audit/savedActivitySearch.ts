import { can, scopes } from "../../shared/access/permissions";
import type { Me } from "../../shared/api/accessClient";
import type { ActivityFilters } from "./model";
import { explicitPeriod } from "./activityQueries";
export function cleanActivitySearch(
  raw: unknown,
  me: Me,
): ActivityFilters | null {
  if (!can(me, "audit.read") || !raw || typeof raw !== "object") return null;
  const value = raw as Partial<ActivityFilters>;
  const keys = [
    "scope_id",
    "user_id",
    "search",
    "action",
    "outcome",
    "from",
    "to",
  ] as const;
  if (
    keys.some(
      (key) =>
        typeof value[key] !== "string" ||
        value[key]!.length > (key === "search" ? 150 : 100),
    )
  )
    return null;
  const clean = Object.fromEntries(
    keys.map((key) => [key, value[key]!.trim()]),
  ) as ActivityFilters;
  if (
    (clean.scope_id && !scopes(me, "audit.read").includes(clean.scope_id)) ||
    (clean.user_id &&
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(clean.user_id)) ||
    [clean.action, clean.outcome].some(
      (text) => text && !/^[a-zA-Z0-9_.-]+$/.test(text),
    )
  )
    return null;
  try {
    explicitPeriod(clean.from, clean.to);
  } catch {
    return null;
  }
  return clean;
}
