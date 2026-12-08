import {
  api as transport,
  ApiError,
  type ApiClient,
  type Body,
  type Me,
} from "../../shared/api/accessClient";
import type { components } from "../../contract";
class AuthApi {
  constructor(private client: ApiClient) {}
  passwordPolicy = async (signal?: AbortSignal) => {
    const response = await this.client.request<{
      password_policy: components["schemas"]["PasswordPolicy"];
    }>("/auth/csrf", "GET", undefined, signal);
    if (!response.password_policy)
      throw new Error("No se recibieron los requisitos de contraseña.");
    return response.password_policy;
  };
  async login(body: Body<"login">) {
    const me = await this.client.request<Me>("/auth/login", "POST", body);
    this.client.clear();
    await this.client.renewCsrf();
    return me;
  }
  me = () => this.client.request<Me>("/auth/me");
  logout = () => this.client.request("/auth/logout", "POST");
  activity = () => this.client.request("/auth/activity", "POST");
  resetRequest = (body: Body<"requestReset">) =>
    this.client.request("/auth/password-reset/request", "POST", body);
  resetConfirm = (body: Body<"confirmReset">) =>
    this.client
      .request("/auth/password-reset/confirm", "POST", body)
      .catch((error: unknown) => {
        const message = "Elige una contraseña distinta de la actual.";
        if (
          error instanceof ApiError &&
          error.code === "validation_error" &&
          error.serverMessage === message
        ) {
          error.message = message;
        }
        throw error;
      });
  inviteAccept = (body: Body<"acceptInvitation">) =>
    this.client.request("/auth/invitations/accept", "POST", body);
}
export const createAuthApi = (client: ApiClient) => new AuthApi(client);
export const authApi = createAuthApi(transport);
