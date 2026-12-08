import { api } from "../../shared/api/accessClient";
import { useLoad } from "../../shared/hooks/useLoad";
import { authApi } from "./api";
export function usePasswordPolicy() {
  return useLoad(
    JSON.stringify(["password-policy", api.sessionGeneration()]),
    (signal) => authApi.passwordPolicy(signal),
  );
}
