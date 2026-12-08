import { expect, it } from "vitest";
import { validatePersonNames } from "./personNames";
import { can, scopes, scopeLabel } from "./permissions";
import type { Me } from "../api/accessClient";
it("rechaza nombres vacíos y combinación mayor a 150; metadata de áreas no autoriza", () => {
  expect(
    validatePersonNames({ first_name: "  ", last_name: "Ruiz" })?.fields
      .first_name,
  ).toBeTruthy();
  expect(
    validatePersonNames({
      first_name: "a".repeat(100),
      last_name: "b".repeat(60),
    }),
  ).toBeTruthy();
  expect(
    validatePersonNames({ first_name: "Ana", last_name: "Ruiz" }),
  ).toBeUndefined();
  const me: Me = {
    user: {
      id: "actor",
      display_name: "Persona sintética",
      email: "actor@tfm.test",
      status: "active",
      scope_id: "a",
      created_at: "",
      updated_at: "",
    },
    session: { idle_expires_at: "", absolute_expires_at: "" },
    capabilities: [],
    configuration: {
      sections: ["profile", "security", "own_permissions"],
      contexts: [],
      permission_groups: [],
    },
    scopes: [
      { id: "a", name: "Área sintética" },
      { id: "otra", name: "Otra área" },
    ],
  };
  expect(scopeLabel("a", me)).toBe("Área sin identificar");
  me.configuration.contexts = [
    {
      scope_id: "a",
      area: { id: "organizational-area", code: "COM", name: "Comercial" },
      role: "viewer",
      users_scope: "none",
      supervisor_id: null,
    },
  ];
  expect(scopeLabel("a", me)).toBe("COM");
  expect(scopeLabel("organizational-area", me)).toBe("Área sin identificar");
  expect(scopes(me, "accounts.read")).toEqual([]);
  expect(can(me, "accounts.read", "otra")).toBe(false);
  expect(scopeLabel("sin-metadata", me)).toBe("Área sin identificar");
});
