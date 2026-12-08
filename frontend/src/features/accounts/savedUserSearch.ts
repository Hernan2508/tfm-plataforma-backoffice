import { can, scopes } from "../../shared/access/permissions";
import type { Me } from "../../shared/api/accessClient";
export type UserSearch = {
  search: string;
  status: string;
  scope: string;
  archived: string;
};
export function cleanUserSearch(raw: unknown, me: Me): UserSearch | null {
  if (!can(me, "accounts.read") || !raw || typeof raw !== "object") return null;
  const value = raw as Partial<UserSearch>;
  if (
    typeof value.search !== "string" ||
    value.search.length > 150 ||
    typeof value.status !== "string" ||
    !["", "active", "pending", "inactive"].includes(value.status) ||
    typeof value.scope !== "string" ||
    (value.scope && !scopes(me, "accounts.read").includes(value.scope)) ||
    typeof value.archived !== "string" ||
    !["exclude", "only", "all"].includes(value.archived)
  )
    return null;
  return {
    search: value.search.trim(),
    status: value.status,
    scope: value.scope,
    archived: value.archived,
  };
}
