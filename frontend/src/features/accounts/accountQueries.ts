export type ArchivedFilter = "exclude" | "only" | "all";
export function userQuery(
  search: string,
  status: string,
  scope: string,
  page: number,
  archived: ArchivedFilter = "exclude",
) {
  return (
    "?" +
    new URLSearchParams({
      ...(search ? { search } : {}),
      ...(status ? { status } : {}),
      ...(scope ? { scope_id: scope } : {}),
      ...(archived !== "exclude" ? { archived } : {}),
      page: String(page),
    })
  );
}
export function userSummaryQuery(
  search: string,
  scope: string,
  archived: ArchivedFilter = "exclude",
) {
  return (
    "?" +
    new URLSearchParams({
      ...(search ? { search } : {}),
      ...(scope ? { scope_id: scope } : {}),
      ...(archived !== "exclude" ? { archived } : {}),
    })
  );
}
