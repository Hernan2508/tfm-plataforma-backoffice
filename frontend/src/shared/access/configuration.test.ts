import { expect, it } from "vitest";
import type { Me } from "../api/accessClient";
import {
  configurationAreaAdmin,
  configurationCan,
  configurationSection,
} from "./configuration";
function identity(): Me {
  return {
    user: {
      id: "actor",
      scope_id: "scope-a",
      display_name: "Actor sintético",
      email: "actor@tfm.test",
      status: "active",
      created_at: "",
      updated_at: "",
    },
    session: { idle_expires_at: "", absolute_expires_at: "" },
    capabilities: [],
    configuration: {
      sections: ["profile", "security", "own_permissions"],
      contexts: [
        {
          area: { id: "area-a", code: "A", name: "Área sintética" },
          scope_id: "scope-a",
          role: "administrator",
          users_scope: "none",
          supervisor_id: null,
        },
      ],
      permission_groups: [],
    },
  };
}
it("la etiqueta Admin no habilita Usuarios ni Actividad cuando el servidor no entrega esas secciones", () => {
  const me = identity();
  expect(configurationSection(me, "users")).toBe(false);
  expect(configurationSection(me, "activity")).toBe(false);
  expect(configurationAreaAdmin(me, "scope-a")).toBe(false);
});
it("usa scope_id exacto, ámbito efectivo y capacidad del servidor; Area.id es otra identidad", () => {
  const me = identity();
  me.configuration.sections.push("users");
  me.configuration.contexts[0].users_scope = "area";
  me.configuration.permission_groups.push({
    module: "configuration",
    scope_id: "scope-a",
    scope_name: "Área sintética",
    resource_id: null,
    resource_name: null,
    effective_scope: "area",
    capabilities: ["accounts.update"],
  });
  expect(configurationSection(me, "users")).toBe(true);
  expect(configurationAreaAdmin(me, "scope-a")).toBe(true);
  expect(configurationAreaAdmin(me, "area-a")).toBe(false);
  expect(configurationCan(me, "accounts.update", "scope-a")).toBe(true);
  expect(configurationCan(me, "accounts.update", "scope-b")).toBe(false);
  me.configuration.contexts[0].users_scope = "team";
  expect(configurationAreaAdmin(me, "scope-a")).toBe(false);
});
