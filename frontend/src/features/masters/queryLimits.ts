import { ApiError } from "../../shared/api/accessClient";
import type { components } from "../../contract";
export type ValueFilters = Record<
  string,
  components["schemas"]["MasterColumnFilterSelection"]
>;
export type RowsSort = components["schemas"]["MasterRowsSort"];
export function cleanValueFilters(
  raw: unknown,
  fields: Set<string>,
): ValueFilters | undefined {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const entries = Object.entries(raw);
  for (const [id, value] of entries) {
    if (!fields.has(id) || !value || typeof value !== "object")
      return undefined;
    const validKeys = (keys: unknown) =>
      Array.isArray(keys) &&
      keys.every(
        (key) => typeof key === "string" && /^[a-f0-9]{64}$/.test(key),
      ) &&
      new Set(keys).size === keys.length;
    if (value.mode === "values") {
      if (
        Object.keys(value).some((key) => !["mode", "keys"].includes(key)) ||
        !validKeys(value.keys)
      )
        return undefined;
    } else if (value.mode === "all") {
      if (
        Object.keys(value).some(
          (key) => !["mode", "exclude_keys"].includes(key),
        ) ||
        !validKeys(value.exclude_keys)
      )
        return undefined;
    } else if (value.mode === "search") {
      if (
        Object.keys(value).some(
          (key) =>
            !["mode", "search", "include_keys", "exclude_keys"].includes(key),
        ) ||
        typeof value.search !== "string" ||
        Array.from(value.search).length > 150 ||
        !validKeys(value.include_keys) ||
        !validKeys(value.exclude_keys) ||
        value.include_keys.some((key: string) =>
          value.exclude_keys.includes(key),
        )
      )
        return undefined;
    } else return undefined;
  }
  const filters = Object.fromEntries(entries) as ValueFilters;
  try {
    validateMasterQuery({
      column_filters_v2: { version: 2, columns: filters },
    });
    return filters;
  } catch {
    return undefined;
  }
}
export function validateMasterQuery(body: object) {
  const query = body as {
    column_filters?: Record<string, string>;
    column_filters_v2?: { columns: ValueFilters };
    q?: string;
    value_search?: string;
  };
  const legacy = Object.keys(query.column_filters ?? {});
  const selections = Object.entries(query.column_filters_v2?.columns ?? {});
  const fail = (message: string): never => {
    const error = new ApiError(400, "validation_error");
    error.message = message;
    throw error;
  };
  if (new Set([...legacy, ...selections.map(([id]) => id)]).size > 20)
    fail("Puedes combinar hasta 20 columnas.");
  if (selections.some(([id]) => legacy.includes(id)))
    fail(
      "Retira el filtro anterior de la columna antes de aplicar una selección de valores.",
    );
  const keys = selections.reduce(
    (total, [, selection]) =>
      total +
      (selection.mode === "values"
        ? selection.keys.length
        : selection.mode === "all"
          ? selection.exclude_keys.length
          : selection.include_keys.length + selection.exclude_keys.length),
    0,
  );
  if (keys > 200)
    fail("La consulta admite como máximo 200 valores y excepciones en total.");
  for (const [, selection] of selections) {
    const groups =
      selection.mode === "values"
        ? [selection.keys]
        : selection.mode === "all"
          ? [selection.exclude_keys]
          : [selection.include_keys, selection.exclude_keys];
    if (groups.some((group) => new Set(group).size !== group.length))
      fail("La selección contiene valores repetidos.");
    if (
      selection.mode === "search" &&
      selection.include_keys.some((key) => selection.exclude_keys.includes(key))
    )
      fail("Un valor no puede estar incluido y excluido a la vez.");
  }
  if (
    [
      query.q,
      query.value_search,
      ...selections.flatMap(([, value]) =>
        value.mode === "search" ? [value.search] : [],
      ),
    ].some((value) => value !== undefined && Array.from(value).length > 150)
  )
    fail("La búsqueda admite hasta 150 caracteres.");
  if (new TextEncoder().encode(JSON.stringify(body)).byteLength > 8192)
    fail(
      "La consulta supera el tamaño permitido. Reduce valores o excepciones antes de aplicar.",
    );
}
