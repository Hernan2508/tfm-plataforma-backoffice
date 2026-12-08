import type { paths } from "../../contract";
export type ActivitySummary =
  paths["/access-events/summary"]["get"]["responses"][200]["content"]["application/json"];
export type ActivityFilters = {
  scope_id: string;
  user_id: string;
  search: string;
  action: string;
  outcome: string;
  from: string;
  to: string;
};
