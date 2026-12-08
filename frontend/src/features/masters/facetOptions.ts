import { ApiError } from "../../shared/api/accessClient";
import { mastersApi } from "./api";
import {
  validateMasterQuery,
  type ValueFilters,
  type RowsSort,
} from "./queryLimits";
import type { MasterFacetOptions, ValueSelection } from "./MasterValueFilter";
import type { ColumnFilters } from "./MasterColumnFilters";
type Target = {
  masterId: string;
  id: string;
  draftId?: string;
  kind: "draft" | "version" | "import" | "source";
  revision?: number;
  schemaId: string;
};
export function replaceValueSelection(
  legacy: ColumnFilters,
  filters: ValueFilters,
  field: string,
  value: ValueSelection | undefined,
) {
  const nextLegacy = { ...legacy };
  delete nextLegacy[field];
  const next = { ...filters };
  if (value && !(value.mode === "all" && !value.exclude_keys.length))
    next[field] = value;
  else delete next[field];
  return { legacy: nextLegacy, filters: next };
}
export function createMasterFacets({
  target,
  contextKey,
  legacy,
  filters,
  sort,
  issue,
  onApply,
  onSort,
  onRefresh,
}: {
  target: Target;
  contextKey: string;
  legacy: ColumnFilters;
  filters: ValueFilters;
  sort?: RowsSort;
  issue?: "all" | "error" | "warning";
  onApply: (legacy: ColumnFilters, filters: ValueFilters) => void;
  onSort: (sort: RowsSort | undefined) => void;
  onRefresh?: () => void;
}): MasterFacetOptions {
  const body = (field: string, value: ValueSelection | undefined) => {
    const next = replaceValueSelection(legacy, filters, field, value);
    return {
      ...next,
      body: {
        page: 1,
        page_size: 50,
        column_filters: next.legacy,
        column_filters_v2: { version: 2 as const, columns: next.filters },
        ...(sort ? { sort } : {}),
        ...(target.revision !== undefined
          ? { expected_revision: target.revision }
          : {}),
        ...(issue ? { issue } : {}),
      },
    };
  };
  return {
    contextKey,
    filters,
    sort,
    onRefresh,
    validateCommit: (field, value, nextSort) =>
      validateMasterQuery({ ...body(field, value).body, sort: nextSort }),
    commit: (field, value, nextSort) => {
      const next = body(field, value);
      validateMasterQuery({ ...next.body, sort: nextSort });
      onApply(next.legacy, next.filters);
      onSort(nextSort);
    },
    validate: (field, value) => validateMasterQuery(body(field, value).body),
    onApply: (field, value) => {
      const next = body(field, value);
      validateMasterQuery(next.body);
      onApply(next.legacy, next.filters);
    },
    onSort: (nextSort) => {
      validateMasterQuery({ ...body("", undefined).body, sort: nextSort });
      onSort(nextSort);
    },
    onClear: () => onApply({}, {}),
    restore: (nextLegacy, nextFilters, nextSort) => {
      validateMasterQuery({
        ...body("", undefined).body,
        column_filters: nextLegacy,
        column_filters_v2: { version: 2, columns: nextFilters },
        sort: nextSort,
      });
      onApply(nextLegacy, nextFilters);
      onSort(nextSort);
    },
    load: async (field, value_search, cursor, signal) => {
      const ownLegacy = { ...legacy };
      delete ownLegacy[field];
      const ownFilters = { ...filters };
      delete ownFilters[field];
      const common = {
        direction: "asc" as const,
        nulls: "first" as const,
        field_id: field,
        value_search,
        ...(cursor ? { cursor } : {}),
        column_filters: ownLegacy,
        column_filters_v2: { version: 2 as const, columns: ownFilters },
      };
      if (
        (target.kind === "draft" || target.kind === "import") &&
        target.revision === undefined
      )
        throw new ApiError(409, "conflict");
      const result = await (target.kind === "draft"
        ? mastersApi.draftColumnValues(
            target.masterId,
            target.id,
            { ...common, expected_revision: target.revision! },
            signal,
          )
        : target.kind === "import"
          ? mastersApi.importColumnValues(
              target.masterId,
              target.draftId!,
              target.id,
              {
                ...common,
                expected_revision: target.revision!,
                issue: issue ?? "all",
              },
              signal,
            )
          : target.kind === "version"
            ? mastersApi.versionColumnValues(
                target.masterId,
                target.id,
                common,
                signal,
              )
            : mastersApi.sourceColumnValues(
                target.masterId,
                target.id,
                common,
                signal,
              ));
      if (
        result.context.id !== target.id ||
        result.context.kind !== target.kind ||
        result.context.schema_id !== target.schemaId ||
        ((target.kind === "draft" || target.kind === "import") &&
          result.context.revision !== target.revision)
      )
        throw new ApiError(409, "conflict");
      return result;
    },
  };
}
