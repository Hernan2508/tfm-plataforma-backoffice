import type { paths } from "../../contract";
export type Profile =
  paths["/profile"]["get"]["responses"][200]["content"]["application/json"];
export type ProfilePatch = NonNullable<
  paths["/profile"]["patch"]["requestBody"]
>["content"]["application/json"];
