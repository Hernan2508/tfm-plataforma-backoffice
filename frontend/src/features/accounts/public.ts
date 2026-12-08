import { accountsApi } from "./api";
// Read-only interface for accounts visible to the current actor.
export const listAuthorizedAccounts = (query = "", signal?: AbortSignal) =>
  accountsApi.users(query, signal);
