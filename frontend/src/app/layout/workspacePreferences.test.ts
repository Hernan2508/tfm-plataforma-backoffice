// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import {
  cleanInterfaceOptions,
  defaultInterfaceOptions,
  interfaceKey,
  readInterfaceOptions,
  writeInterfaceOptions,
} from "./workspacePreferences";
afterEach(() => localStorage.clear());
it("aísla preferencias por cuenta y persiste solo metadata acotada", () => {
  const value = {
    ...defaultInterfaceOptions,
    collapsed: true,
    expanded: ["masters"],
    favorites: ["/profile"],
    recent: ["/security"],
    density: "compact" as const,
    text: "large" as const,
    motion: "reduced" as const,
    personalTimeZone: "Europe/Madrid",
  };
  writeInterfaceOptions("actor sintético", value);
  expect(readInterfaceOptions("actor sintético")).toEqual(value);
  expect(readInterfaceOptions("otro actor")).toEqual(defaultInterfaceOptions);
  const saved = JSON.parse(
    localStorage.getItem(interfaceKey("actor sintético"))!,
  );
  expect(Object.keys(saved).sort()).toEqual([
    "collapsed",
    "density",
    "expanded",
    "favorites",
    "homeHidden",
    "homeOrder",
    "motion",
    "personalTimeZone",
    "recent",
    "text",
  ]);
});
it("rechaza valores ajenos, URLs externas y parámetros; limita cinco favoritos", () => {
  const cleaned = cleanInterfaceOptions({
    collapsed: "yes",
    expanded: ["masters", "unknown"],
    favorites: [
      "https://other.test",
      "//other.test",
      "/profile?token=x",
      "/security#secret",
      "/profile",
      "/permissions",
      "/masters",
      "/etl",
      "/reports",
      "/extra",
    ],
    density: "other",
    text: "other",
    motion: "other",
    personalTimeZone: "Invalid/Zone",
  });
  expect(cleaned.collapsed).toBe(false);
  expect(cleaned.expanded).toEqual(["masters"]);
  expect(cleaned.favorites.length).toBeLessThanOrEqual(5);
  expect(cleaned.favorites).not.toContain("//other.test");
  expect(cleaned.favorites).not.toContain("/profile?token=x");
  expect(cleaned.density).toBe("comfortable");
  expect(cleaned.personalTimeZone).toBe("America/Lima");
});
it("tolera almacenamiento inválido sin recuperar datos de otra cuenta", () => {
  localStorage.setItem(interfaceKey("actor"), "{");
  expect(readInterfaceOptions("actor")).toEqual(defaultInterfaceOptions);
});
