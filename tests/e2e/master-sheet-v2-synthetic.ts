import { createHash, randomUUID } from "node:crypto";

// Synthetic UI data only. This helper neither sends requests nor validates server authority.
export function syntheticFilterKey(
  masterId: string,
  fieldId: string,
  value: string | null,
) {
  const suffix = value === null ? "null" : `text|${value}`;
  return createHash("sha256")
    .update(`tfm-filter-v2|${masterId}|${fieldId}|${suffix}`, "utf8")
    .digest("hex");
}

export function syntheticThousandFacetScenario(identity: {
  masterId: string;
  valueFieldId: string;
  groupFieldId: string;
}) {
  const special: Array<string | null> = [
    null,
    "",
    " ",
    "A",
    "AA",
    "a",
    "á",
    `QA íntegro ${"é漢".repeat(180)} final`,
  ];
  const values = [
    ...special,
    ...Array.from(
      { length: 1000 - special.length },
      (_, index) =>
        `Valor QA ${String(index + special.length).padStart(4, "0")}`,
    ),
  ];
  const rows = values.map((value, index) => ({
    id: randomUUID(),
    source_row_number: index + 2,
    values: {
      [identity.valueFieldId]: value,
      [identity.groupFieldId]: index % 2 ? "Grupo B" : "Grupo A",
    },
  }));
  const facets = values
    .map((value) => ({
      key: syntheticFilterKey(identity.masterId, identity.valueFieldId, value),
      value,
      count: 1,
    }))
    .sort((left, right) =>
      left.value === null
        ? right.value === null
          ? 0
          : -1
        : right.value === null
          ? 1
          : left.value < right.value
            ? -1
            : left.value > right.value
              ? 1
              : 0,
    );
  const keyFor = (value: string | null) =>
    syntheticFilterKey(identity.masterId, identity.valueFieldId, value);
  return {
    rows,
    facets,
    distinctCount: values.length,
    keys: {
      absentOrNull: keyFor(null),
      empty: keyFor(""),
      spaces: keyFor(" "),
      exactA: keyFor("A"),
      exactAA: keyFor("AA"),
      lowercaseA: keyFor("a"),
      longValue: keyFor(special[7]),
      outsideFirstPage: keyFor("Valor QA 0999"),
    },
  };
}

export type SyntheticQueryContext = {
  kind: "draft" | "version" | "import" | "source";
  id: string;
  schema_id: string;
  revision: number | null;
};
export type SyntheticSheetRow = {
  id: string;
  values: Record<string, string | null>;
  source_row_number: number;
};
export type SyntheticFacetValue = {
  key: string;
  value: string | null;
  count: number;
};

// Build the response envelope only. The UI case explicitly supplies its selected rows;
// this is not a second implementation or certification of backend filtering/authority.
export function syntheticRowsQueryResult(input: {
  context: SyntheticQueryContext;
  allRows: SyntheticSheetRow[];
  matchingRows?: SyntheticSheetRow[];
  page?: number;
  pageSize?: number;
  sourceSchema?: Record<string, unknown>;
}) {
  const { context, allRows } = input;
  const rows = input.matchingRows ?? allRows;
  const page = input.page ?? 1,
    pageSize = input.pageSize ?? 50;
  if (page < 1 || pageSize < 1 || pageSize > 100)
    throw new Error("Paginación sintética fuera del contrato");
  if (context.kind === "source" && !input.sourceSchema)
    throw new Error("El mock source necesita schema completo");
  const results = rows
    .slice((page - 1) * pageSize, page * pageSize)
    .map((row) => {
      const common = { id: row.id, values: row.values };
      if (context.kind === "source")
        return { ...common, source_row_number: row.source_row_number };
      if (context.kind === "import")
        return {
          ...common,
          diagnostics: [],
          source_row_number: row.source_row_number,
        };
      return common;
    });
  return {
    context,
    total_count: allRows.length,
    count: rows.length,
    page,
    page_size: pageSize,
    next_page: page * pageSize < rows.length ? page + 1 : null,
    previous_page: page > 1 ? page - 1 : null,
    results,
    ...(context.kind === "source"
      ? { source_id: context.id, schema: input.sourceSchema }
      : {}),
  };
}

export function syntheticFacetQueryResult(input: {
  context: SyntheticQueryContext;
  fieldId: string;
  orderedValues: SyntheticFacetValue[];
  matchedRowCount: number;
  offset?: number;
  nextCursor: string | null;
}) {
  const offset = input.offset ?? 0;
  if (offset < 0) throw new Error("Offset sintético inválido");
  return {
    context: input.context,
    field_id: input.fieldId,
    matched_row_count: input.matchedRowCount,
    distinct_count: input.orderedValues.length,
    values: input.orderedValues.slice(offset, offset + 50),
    next_cursor:
      offset + 50 < input.orderedValues.length ? input.nextCursor : null,
  };
}
