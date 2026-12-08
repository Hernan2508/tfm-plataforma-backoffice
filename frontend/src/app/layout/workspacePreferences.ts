import { cleanPersonalTimeZone } from "../../shared/personalTime";
export type InterfaceOptions = {
  collapsed: boolean;
  expanded: string[];
  favorites: string[];
  recent: string[];
  density: "comfortable" | "compact";
  text: "normal" | "large";
  motion: "system" | "reduced";
  homeOrder: string[];
  homeHidden: string[];
  personalTimeZone: string;
};
export const defaultInterfaceOptions: InterfaceOptions = {
  collapsed: false,
  expanded: [],
  favorites: [],
  recent: [],
  density: "comfortable",
  text: "normal",
  motion: "system",
  homeOrder: ["configuration", "masters", "etl", "reports"],
  homeHidden: [],
  personalTimeZone: "America/Lima",
};
const ids = (raw: unknown, limit: number) =>
  Array.isArray(raw)
    ? [
        ...new Set(
          raw.filter(
            (item): item is string =>
              typeof item === "string" &&
              item.length <= 180 &&
              !item.includes("?") &&
              !item.includes("#"),
          ),
        ),
      ].slice(0, limit)
    : [];
export function cleanInterfaceOptions(raw: unknown): InterfaceOptions {
  if (!raw || typeof raw !== "object") return { ...defaultInterfaceOptions };
  const value = raw as Partial<InterfaceOptions>;
  return {
    collapsed: value.collapsed === true,
    expanded: ids(value.expanded, 4).filter((id) =>
      ["configuration", "masters", "etl", "reports"].includes(id),
    ),
    favorites: ids(value.favorites, 5).filter(
      (path) => path.startsWith("/") && !path.startsWith("//"),
    ),
    recent: ids(value.recent, 5).filter(
      (path) => path.startsWith("/") && !path.startsWith("//"),
    ),
    density: value.density === "compact" ? "compact" : "comfortable",
    text: value.text === "large" ? "large" : "normal",
    motion: value.motion === "reduced" ? "reduced" : "system",
    personalTimeZone: cleanPersonalTimeZone(value.personalTimeZone),
    homeOrder: [
      ...ids(value.homeOrder, 4).filter((id) =>
        ["configuration", "masters", "etl", "reports"].includes(id),
      ),
      ...defaultInterfaceOptions.homeOrder.filter(
        (id) => !ids(value.homeOrder, 4).includes(id),
      ),
    ],
    homeHidden: ids(value.homeHidden, 4).filter((id) =>
      ["configuration", "masters", "etl", "reports"].includes(id),
    ),
  };
}
export const interfaceKey = (userId: string) =>
  `bigic.interface.v1:${encodeURIComponent(userId)}`;
export function readInterfaceOptions(userId: string) {
  try {
    return cleanInterfaceOptions(
      JSON.parse(localStorage.getItem(interfaceKey(userId)) ?? "null"),
    );
  } catch {
    return { ...defaultInterfaceOptions };
  }
}
export function writeInterfaceOptions(
  userId: string,
  options: InterfaceOptions,
) {
  localStorage.setItem(
    interfaceKey(userId),
    JSON.stringify(cleanInterfaceOptions(options)),
  );
}
