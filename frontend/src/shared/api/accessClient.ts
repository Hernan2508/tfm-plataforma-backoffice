import type { operations, components } from "../../contract";
import { uploadResponse, type ProgressListener } from "./transfer";
export type Me = components["schemas"]["Me"];
export type User = components["schemas"]["User"];
export type Grant = components["schemas"]["Grant"];
export type Capability = Grant["capability"];
export type Master = components["schemas"]["Master"];
export type AuditEvent = components["schemas"]["AuditEvent"];
export type Page<T> = {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
};
export type Body<K extends keyof operations> = operations[K] extends {
  requestBody: { content: { "application/json": infer B } };
}
  ? B
  : never;
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public fields: Record<string, string[]> = {},
    public retryAfter = 0,
    public serverMessage?: string,
    public transport?: "network" | "timeout",
  ) {
    super(
      transport === "network"
        ? "No se pudo conectar con el servidor. Comprueba la conexión y vuelve a consultar."
        : transport === "timeout"
          ? "La solicitud tardó demasiado. Consulta su estado antes de repetir una operación."
          : errorMessage(status, code, retryAfter),
    );
  }
}

export function errorMessage(status: number, code: string, retry = 0) {
  if (code === "authentication_failed")
    return "No pudimos iniciar sesión. Revisa tu correo y contraseña.";
  if (code === "not_authenticated" || code === "session_expired")
    return "Tu sesión terminó. Inicia sesión de nuevo.";
  if (code === "csrf_failed")
    return "La protección del formulario cambió. Vuelve a intentarlo.";
  if (code === "permission_denied")
    return "No tienes permiso para realizar esta operación.";
  if (status === 429 && retry >= 3600) {
    const hours = Math.ceil(retry / 3600);
    return `Has realizado varios intentos. Vuelve a intentarlo en ${hours} ${hours === 1 ? "hora" : "horas"}.`;
  }
  if (status === 429)
    return `Has realizado varios intentos. Espera${retry ? ` ${retry} segundos` : " un momento"} antes de volver a intentarlo.`;
  if (status === 503)
    return "El servicio no está disponible. Inténtalo más tarde.";
  if (code === "invalid_link")
    return "El enlace no es válido o ha vencido. Solicita uno nuevo.";
  if (status === 409)
    return "La operación entra en conflicto con el estado actual. Actualiza los datos y revisa los cambios.";
  if (status === 404) return "No se encontró el recurso solicitado.";
  if (status === 400) return "Revisa los campos del formulario.";

  return "No pudimos completar la operación. Inténtalo de nuevo.";
}
export class ApiClient {
  private csrf = "";
  private csrfPending?: Promise<void>;
  private generation = 0;
  private sessionAbort = new AbortController();
  onSessionLost = (_code?: string) => {};

  constructor(
    private fetcher: typeof fetch = (...args) => fetch(...args),
    private createXhr: () => XMLHttpRequest = () => new XMLHttpRequest(),
  ) {}

  private progress(
    listener: ProgressListener | undefined,
    generation: number,
    signal?: AbortSignal,
  ): ProgressListener {
    return (value) => {
      if (generation !== this.generation || signal?.aborted) return;
      try {
        listener?.(value);
      } catch {
        /* Progress observers cannot repeat or invalidate an HTTP operation. */
      }
    };
  }

  clear() {
    this.sessionAbort.abort();
    this.sessionAbort = new AbortController();
    this.csrf = "";
    this.csrfPending = undefined;
    this.generation++;
  }

  sessionGeneration() {
    return this.generation;
  }
  sessionSignal() {
    return this.sessionAbort.signal;
  }
  async stream(path: string, signal: AbortSignal) {
    return this.send(
      path,
      "GET",
      undefined,
      signal,
      "text/event-stream",
      undefined,
      25_000,
    );
  }

  async renewCsrf() {
    const generation = this.generation;
    const pending =
      this.csrfPending ??
      this.request<{ csrf_token: string }>("/auth/csrf")
        .then((r) => {
          if (generation === this.generation) this.csrf = r.csrf_token;
        })
        .finally(() => {
          if (this.csrfPending === pending) this.csrfPending = undefined;
        });
    this.csrfPending = pending;
    await pending;
  }

  async csrfToken() {
    await this.renewCsrf();
    return this.csrf;
  }

  async request<T = void>(
    path: string,
    method = "GET",
    body?: unknown,
    signal?: AbortSignal,
    onProgress?: ProgressListener,
  ): Promise<T> {
    const generation = this.generation;
    const response = await this.send(
      path,
      method,
      body,
      signal,
      "application/json",
      onProgress,
    );
    const data =
      response.status === 204
        ? undefined
        : await response.json().catch(() => undefined);
    if (generation !== this.generation)
      throw new ApiError(403, "session_expired");
    signal?.throwIfAborted();
    return data as T;
  }

  async download(
    path: string,
    signal?: AbortSignal,
    onProgress?: ProgressListener,
    accept = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ): Promise<Blob> {
    const generation = this.generation;
    const report = this.progress(onProgress, generation, signal);
    report({ phase: "preparing", loaded: 0, total: null });
    if (generation !== this.generation)
      throw new ApiError(403, "session_expired");
    signal?.throwIfAborted();
    const response = await this.send(path, "GET", undefined, signal, accept);
    let blob: Blob;
    if (onProgress && response.body) {
      const encoding = response.headers.get("Content-Encoding");
      const length = Number(response.headers.get("Content-Length"));
      const total =
        (!encoding || encoding === "identity") &&
        Number.isSafeInteger(length) &&
        length > 0
          ? length
          : null;
      const reader = response.body.getReader();
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let loaded = 0;
      const abortReader = () => {
        void reader.cancel(signal?.reason).catch(() => {});
      };
      signal?.addEventListener("abort", abortReader, { once: true });
      try {
        while (true) {
          if (generation !== this.generation)
            throw new ApiError(403, "session_expired");
          signal?.throwIfAborted();
          const result = await reader.read();
          if (generation !== this.generation)
            throw new ApiError(403, "session_expired");
          signal?.throwIfAborted();
          if (result.done) break;
          const chunk = new Uint8Array(result.value);
          chunks.push(chunk);
          loaded += chunk.byteLength;
          report({
            phase: "download",
            loaded,
            total: total && loaded <= total ? total : null,
          });
        }
        blob = new Blob(chunks, {
          type:
            response.headers.get("Content-Type") ?? "application/octet-stream",
        });
      } catch (error) {
        await reader.cancel().catch(() => {});
        signal?.throwIfAborted();
        if (error instanceof ApiError) throw error;
        throw new ApiError(503, "service_unavailable");
      } finally {
        signal?.removeEventListener("abort", abortReader);
        reader.releaseLock();
      }
    } else blob = await response.blob();
    if (generation !== this.generation)
      throw new ApiError(403, "session_expired");
    signal?.throwIfAborted();
    return blob;
  }

  private async send(
    path: string,
    method: string,
    body: unknown,
    signal: AbortSignal | undefined,
    accept: string,
    onProgress?: ProgressListener,
    timeout = 15_000,
  ): Promise<Response> {
    const generation = this.generation;
    if (method !== "GET" && !this.csrf) await this.renewCsrf();
    if (generation !== this.generation)
      throw new ApiError(403, "session_expired");
    signal?.throwIfAborted();
    const multipart = body instanceof FormData;
    const timeoutSignal =
      onProgress && multipart ? undefined : AbortSignal.timeout(timeout);
    const requestSignal = timeoutSignal
      ? signal
        ? AbortSignal.any([signal, timeoutSignal])
        : timeoutSignal
      : signal;
    let response: Response;
    const headers = {
      Accept: accept,
      ...(body !== undefined && !multipart
        ? { "Content-Type": "application/json" }
        : {}),
      ...(method !== "GET" ? { "X-CSRFToken": this.csrf } : {}),
    };
    try {
      response =
        onProgress && multipart
          ? await uploadResponse({
              url: `/api/v1${path}`,
              method,
              body,
              headers,
              signal,
              onProgress: this.progress(onProgress, generation, signal),
              createXhr: this.createXhr,
              isCurrent: () =>
                generation === this.generation && !signal?.aborted,
            })
          : await this.fetcher(`/api/v1${path}`, {
              method,
              credentials: "same-origin",
              cache: "no-store",
              signal: requestSignal,
              headers,
              ...(body !== undefined
                ? { body: multipart ? body : JSON.stringify(body) }
                : {}),
            });
    } catch (failure) {
      signal?.throwIfAborted();
      if (generation !== this.generation)
        throw new ApiError(403, "session_expired");
      throw new ApiError(
        503,
        "service_unavailable",
        {},
        0,
        undefined,
        timeoutSignal?.aborted ||
          (failure instanceof DOMException && failure.name === "TimeoutError")
          ? "timeout"
          : "network",
      );
    }
    if (generation !== this.generation)
      throw new ApiError(403, "session_expired");
    signal?.throwIfAborted();
    if (!response.ok) {
      const data = await response.json().catch(() => undefined);
      if (generation !== this.generation)
        throw new ApiError(403, "session_expired");
      const code = data?.code ?? "service_unavailable";
      if (code === "csrf_failed") this.csrf = "";
      if (code === "not_authenticated" || code === "session_expired") {
        this.clear();
        this.onSessionLost(code);
      }
      throw new ApiError(
        response.status,
        code,
        data?.fields,
        Number(response.headers.get("Retry-After")) || 0,
        typeof data?.message === "string" ? data.message : undefined,
      );
    }
    return response;
  }
}
export const api = new ApiClient();

export function errorOf(error: unknown) {
  return error instanceof Error
    ? error.message
    : "No pudimos completar la operación.";
}
