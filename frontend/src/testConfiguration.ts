import type { Me } from "./shared/api/accessClient";
// Synthetic server DTO selected explicitly by tests, never used by production.
export function testConfiguration(
  me: Pick<Me, "user" | "capabilities">,
  sections: Me["configuration"]["sections"] = [
    "profile",
    "security",
    "own_permissions",
  ],
): Me["configuration"] {
  const groups = new Map<
    string,
    Me["configuration"]["permission_groups"][number]
  >();
  for (const grant of me.capabilities) {
    const module = grant.capability.startsWith("masters.")
      ? "masters"
      : "configuration";
    const key = JSON.stringify([
      module,
      grant.scope_id,
      grant.resource_id,
      grant.effective_scope,
    ]);
    const group = groups.get(key) ?? {
      module,
      scope_id: grant.scope_id,
      scope_name: "Área sintética",
      resource_id: grant.resource_id,
      resource_name: grant.resource_id ? "Maestra sintética" : null,
      effective_scope: grant.effective_scope,
      capabilities: [],
    };
    group.capabilities.push(grant.capability);
    groups.set(key, group);
  }
  return { sections, contexts: [], permission_groups: [...groups.values()] };
}
