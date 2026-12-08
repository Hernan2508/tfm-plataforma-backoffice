// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  docsRequestInterceptor,
  loadSchema,
  sessionResponseKind,
  schemaForViewer,
  MANAGED_CSRF_VALUE,
} from "./docsTransport";
const schema = {
  openapi: "3.1.0",
  info: { title: "Contrato sintético de prueba", version: "synthetic-test" },
  paths: {},
};

afterEach(() => vi.unstubAllGlobals());

describe("transporte de documentación local", () => {
  it("inicializa solo la presentación CSRF requerida sin modificar el contrato y reemplaza el marcador", async () => {
    const parameter = {
      name: "X-CSRFToken",
      in: "header",
      required: true,
      schema: { type: "string" },
    };
    const contract = {
      ...schema,
      paths: { "/auth/logout": { post: { parameters: [parameter] } } },
    };
    const original = structuredClone(contract);
    const presented = schemaForViewer(contract);
    const paths = presented.paths as typeof contract.paths;
    expect(paths["/auth/logout"].post.parameters[0]).toMatchObject({
      required: true,
      example: MANAGED_CSRF_VALUE,
      schema: { type: "string", default: MANAGED_CSRF_VALUE },
    });
    expect(contract).toEqual(original);
    const csrf = vi.fn().mockResolvedValue("synthetic-current-csrf");
    const request = await docsRequestInterceptor(
      "http://localhost:15174",
      csrf,
    )({
      url: "/api/v1/auth/logout",
      method: "POST",
      headers: { "X-CSRFToken": MANAGED_CSRF_VALUE },
    });
    expect(request.headers).toEqual({
      "X-CSRFToken": "synthetic-current-csrf",
    });
    expect(csrf).toHaveBeenCalledOnce();
  });
  it("consume el contrato del servidor sin generar una copia distinta", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(schema), { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    expect(await loadSchema(new AbortController().signal)).toEqual(schema);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/schema/",
      expect.objectContaining({
        credentials: "same-origin",
        cache: "no-store",
      }),
    );
  });

  it("no consulta CSRF para GET y bloquea otros destinos y rutas", async () => {
    const csrf = vi.fn().mockResolvedValue("actual");
    const intercept = docsRequestInterceptor("http://localhost:15173", csrf);
    await intercept({ url: "/api/v1/auth/me", method: "GET" });
    expect(csrf).not.toHaveBeenCalled();
    await expect(
      intercept({
        url: "https://externo.test/api/v1/auth/login",
        method: "POST",
      }),
    ).rejects.toThrow("Solo se permite");
    await expect(
      intercept({ url: "/fuera-de-api", method: "POST" }),
    ).rejects.toThrow("Solo se permite");
    expect(csrf).not.toHaveBeenCalled();
  });

  it("prepara CSRF antes de cada mutación y retira cabeceras manuales/duplicadas", async () => {
    const csrf = vi
      .fn()
      .mockResolvedValueOnce("primero")
      .mockResolvedValueOnce("segundo");
    const intercept = docsRequestInterceptor("http://localhost:15173", csrf);
    const result = await intercept({
      url: "/api/v1/auth/login",
      method: "POST",
      headers: {
        "X-CSRFToken": "viejo",
        "x-csrftoken": "duplicado",
        Cookie: "manual",
        Authorization: "manual",
      },
    });
    expect(result.headers).toEqual({ "X-CSRFToken": "primero" });
    expect(result.credentials).toBe("same-origin");
    expect(result.redirect).toBe("error");
    expect(
      (await intercept({ url: "/api/v1/auth/logout", method: "POST" })).headers,
    ).toEqual({ "X-CSRFToken": "segundo" });
  });

  it("clasifica solo resultados que cambian o retiran la sesión", () => {
    expect(
      sessionResponseKind({ url: "/api/v1/auth/login", status: 200 }),
    ).toBe("login");
    expect(
      sessionResponseKind({ url: "/api/v1/auth/password-change", status: 204 }),
    ).toBe("retire");
    expect(
      sessionResponseKind({
        url: "/api/v1/users",
        status: 403,
        obj: { code: "session_expired" },
      }),
    ).toBe("expired");
    expect(
      sessionResponseKind({
        url: "/api/v1/users",
        status: 403,
        obj: { code: "permission_denied" },
      }),
    ).toBeUndefined();
    expect(
      sessionResponseKind({
        url: "/api/v1/auth/login",
        status: 403,
        obj: { code: "authentication_failed" },
      }),
    ).toBeUndefined();
  });

  it("sanea un esquema inválido o un fallo de transporte", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response("<html>fallo interno</html>", { status: 503 }),
        ),
    );
    await expect(
      loadSchema(new AbortController().signal),
    ).rejects.toMatchObject({ code: "service_unavailable" });
  });
});
