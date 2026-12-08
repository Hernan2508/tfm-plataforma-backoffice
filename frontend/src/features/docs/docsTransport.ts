import { api, ApiError } from "../../shared/api/accessClient";

export interface ApiSchema {
  openapi: string;
  info: { title: string; version: string };
  [key: string]: unknown;
}
export interface SwaggerRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  credentials?: RequestCredentials;
  redirect?: RequestRedirect;
}
export interface SwaggerResponse {
  url: string;
  status: number;
  obj?: { code?: string };
}

export const MANAGED_CSRF_VALUE = "gestionado-automaticamente";

export function schemaForViewer(schema: ApiSchema): ApiSchema {
  const presentation = structuredClone(schema);
  function visit(value: unknown) {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const object = value as Record<string, unknown>;
    if (object.in === "header" && object.name === "X-CSRFToken") {
      object.example = MANAGED_CSRF_VALUE;
      object.schema = {
        ...(object.schema as Record<string, unknown>),
        default: MANAGED_CSRF_VALUE,
      };
      object.description =
        "Gestionado por el visor. Este texto no es un token: se sustituye por CSRF local al ejecutar.";
    }
    Object.values(object).forEach(visit);
  }
  visit(presentation);
  return presentation;
}

export async function loadSchema(signal: AbortSignal): Promise<ApiSchema> {
  const response = await fetch("/api/schema/", {
    credentials: "same-origin",
    cache: "no-store",
    signal,
  }).catch((error) => {
    if (signal.aborted) throw error;
    throw new ApiError(503, "service_unavailable");
  });
  const schema = await response.json().catch(() => {
    throw new ApiError(503, "service_unavailable");
  });
  if (!response.ok)
    throw new ApiError(
      response.status,
      typeof schema?.code === "string" ? schema.code : "service_unavailable",
    );
  if (
    typeof schema?.openapi !== "string" ||
    typeof schema?.info?.title !== "string" ||
    typeof schema?.info?.version !== "string"
  )
    throw new ApiError(503, "service_unavailable");
  return schema as ApiSchema;
}

export function docsRequestInterceptor(
  origin: string,
  getCsrf: () => Promise<string> = () => api.csrfToken(),
) {
  return async (request: SwaggerRequest) => {
    const url = new URL(request.url, origin);
    if (
      url.origin !== origin ||
      !(url.pathname.startsWith("/api/v1/") || url.pathname === "/api/schema/")
    )
      throw new Error("Solo se permite usar la API de este entorno.");
    const headers = { ...request.headers };
    for (const key of Object.keys(headers))
      if (
        ["cookie", "authorization", "x-csrftoken"].includes(key.toLowerCase())
      )
        delete headers[key];
    if (!["GET", "HEAD"].includes((request.method ?? "GET").toUpperCase()))
      headers["X-CSRFToken"] = await getCsrf();
    return {
      ...request,
      url: url.href,
      credentials: "same-origin" as const,
      redirect: "error" as const,
      headers,
    };
  };
}

export function sessionResponseKind(
  response: SwaggerResponse,
): "login" | "retire" | "expired" | undefined {
  const path = new URL(response.url, window.location.origin).pathname;
  if (
    ["not_authenticated", "session_expired"].includes(response.obj?.code ?? "")
  )
    return "expired";
  if (response.status < 200 || response.status >= 300) return;
  if (path === "/api/v1/auth/login") return "login";
  if (
    [
      "/api/v1/auth/logout",
      "/api/v1/auth/sessions/revoke-all",
      "/api/v1/auth/password-change",
      "/api/v1/auth/password-reset/confirm",
    ].includes(path)
  )
    return "retire";
}
