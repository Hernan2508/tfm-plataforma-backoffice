import type { Me } from "../api/accessClient";
export function configurationSection(
  me: Me,
  section: Me["configuration"]["sections"][number],
) {
  return me.configuration?.sections.includes(section) === true;
}
export function configurationCan(me: Me, capability: string, scope: string) {
  return (
    me.configuration?.permission_groups.some(
      (group) =>
        group.scope_id === scope &&
        group.resource_id === null &&
        group.capabilities.some((value) => value === capability),
    ) === true
  );
}
export function configurationKey(me: Me) {
  return JSON.stringify(me.configuration ?? null);
}
export function configurationAreaAdmin(me: Me, scope: string) {
  return (
    me.configuration?.contexts.some(
      (context) => context.scope_id === scope && context.users_scope === "area",
    ) === true
  );
}
