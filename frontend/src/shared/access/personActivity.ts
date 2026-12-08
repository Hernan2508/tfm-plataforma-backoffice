import type { Me, User } from "../api/accessClient";
import { configurationCan, configurationSection } from "./configuration";
import { can } from "./permissions";

export function canReadPersonActivity(
  me: Me,
  person: Pick<User, "scope_id" | "area_memberships">,
) {
  const scopes = person.area_memberships?.length
    ? (me.configuration?.contexts ?? [])
        .filter((context) =>
          person.area_memberships?.some(
            (membership) => membership.area.id === context.area.id,
          ),
        )
        .map((context) => context.scope_id)
    : [person.scope_id];
  return (
    configurationSection(me, "activity") &&
    scopes.some(
      (scopeId) =>
        can(me, "audit.read", scopeId) &&
        configurationCan(me, "audit.read", scopeId),
    )
  );
}
