import { createAuthApi } from "./features/auth/api";
import { describe, it, expect, vi } from "vitest";
import { ApiClient, ApiError, type Me } from "./shared/api/accessClient";
import { can } from "./shared/access/permissions";
import { activityGate } from "./features/auth/sessionActivity";
import { takeLinkToken } from "./features/auth/linkToken";
import { userQuery } from "./features/accounts/accountQueries";
function json(data: unknown, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}
describe("cliente de sesión y CSRF", () => {
  it("conserva el mensaje de validación del servidor para el editor sin cambiar el mensaje general", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ csrf_token: "sintetico" }))
      .mockResolvedValueOnce(
        json(
          {
            code: "validation_error",
            message:
              "El lote contiene claves repetidas; corrige las claves antes de guardar.",
          },
          400,
        ),
      );
    const client = new ApiClient(fetcher);
    await expect(
      client.request("/masters/synthetic/drafts/draft/rows/batch", "POST", {}),
    ).rejects.toMatchObject({
      status: 400,
      code: "validation_error",
      message: "Revisa los campos del formulario.",
      serverMessage:
        "El lote contiene claves repetidas; corrige las claves antes de guardar.",
    });
  });
  it("descarga binarios con sesión y sin generar actividad ni solicitar CSRF", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(new Blob(["xlsx sintético"]), {
        headers: {
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
      }),
    );
    const client = new ApiClient(fetcher);
    const blob = await client.download("/masters/synthetic/versions/v/export");
    expect(await blob.text()).toBe("xlsx sintético");
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0][0]).toBe(
      "/api/v1/masters/synthetic/versions/v/export",
    );
    expect(fetcher.mock.calls[0][1]).toMatchObject({
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    });
  });
  it("descarta binarios cuyo cuerpo termina después de retirar la sesión", async () => {
    let finish!: (value: Blob) => void;
    const response = new Response();
    vi.spyOn(response, "blob").mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const client = new ApiClient(
      vi.fn<typeof fetch>().mockResolvedValue(response),
    );
    const pending = client.download("/masters/synthetic/versions/v/export");
    while (!finish) await Promise.resolve();
    client.clear();
    finish(new Blob(["sintético"]));
    await expect(pending).rejects.toMatchObject({
      status: 403,
      code: "session_expired",
    });
  });
  it("envía FormData con CSRF sin serializar ni fijar Content-Type", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ csrf_token: "sintetico" }))
      .mockResolvedValueOnce(json({ id: "actor" }));
    const client = new ApiClient(fetcher);
    const body = new FormData();
    body.append(
      "photo",
      new Blob(["fixture de transporte"], { type: "image/png" }),
      "sintetica.png",
    );
    await client.request("/profile/photo", "PUT", body);
    expect(fetcher.mock.calls[1][1]?.body).toBe(body);
    expect(fetcher.mock.calls[1][1]?.headers).toEqual({
      Accept: "application/json",
      "X-CSRFToken": "sintetico",
    });
    expect(fetcher.mock.calls[1][1]).toMatchObject({
      credentials: "same-origin",
      cache: "no-store",
    });
  });
  it("una consulta cancelada no invalida sesión por su error tardío", async () => {
    let resolve!: (response: Response) => void;
    const client = new ApiClient(
      vi.fn<typeof fetch>().mockImplementation(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      ),
    );
    const lost = vi.fn();
    client.onSessionLost = lost;
    const controller = new AbortController();
    const pending = client.request(
      "/users",
      "GET",
      undefined,
      controller.signal,
    );
    controller.abort();
    resolve(json({ code: "not_authenticated" }, 403));
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(lost).not.toHaveBeenCalled();
  });
  it("una renovación antigua no bloquea ni limpia la renovación de la sesión nueva", async () => {
    let old!: (response: Response) => void;
    let fresh!: (response: Response) => void;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            old = r;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            fresh = r;
          }),
      )
      .mockResolvedValue(new Response(null, { status: 204 }));
    const client = new ApiClient(fetcher);
    const previous = client.renewCsrf().catch((e) => e);
    client.clear();
    const current = client.renewCsrf();
    expect(fetcher).toHaveBeenCalledTimes(2);
    old(json({ csrf_token: "anterior" }));
    expect(await previous).toMatchObject({ code: "session_expired" });
    const joined = client.renewCsrf();
    expect(fetcher).toHaveBeenCalledTimes(2);
    fresh(json({ csrf_token: "vigente" }));
    await Promise.all([current, joined]);
    await createAuthApi(client).logout();
    expect(fetcher.mock.calls[2][1]?.headers).toMatchObject({
      "X-CSRFToken": "vigente",
    });
  });
  it("un error tardío de la sesión anterior no retira la nueva sesión", async () => {
    let resolve!: (response: Response) => void;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      )
      .mockResolvedValue(json({ csrf_token: "nueva" }));
    const client = new ApiClient(fetcher);
    const lost = vi.fn();
    client.onSessionLost = lost;
    const pending = createAuthApi(client).me();
    client.clear();
    await client.renewCsrf();
    resolve(json({ code: "not_authenticated" }, 403));
    await expect(pending).rejects.toMatchObject({ code: "session_expired" });
    expect(lost).not.toHaveBeenCalled();
  });
  it("no envía una mutación que esperaba CSRF al retirarse su sesión", async () => {
    let resolve!: (response: Response) => void;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      )
      .mockResolvedValue(new Response(null, { status: 204 }));
    const client = new ApiClient(fetcher);
    const pending = createAuthApi(client).logout();
    client.clear();
    resolve(json({ csrf_token: "anterior" }));
    await expect(pending).rejects.toMatchObject({ code: "session_expired" });
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("obtiene CSRF antes de mutaciones anónimas y renueva después del login", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ csrf_token: "antes" }))
      .mockResolvedValueOnce(json({ user: {} }))
      .mockResolvedValueOnce(json({ csrf_token: "despues" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const client = new ApiClient(fetcher);
    await createAuthApi(client).login({
      email: "usuario@tfm.test",
      password: "sintetica",
    });
    await createAuthApi(client).logout();
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual([
      "/api/v1/auth/csrf",
      "/api/v1/auth/login",
      "/api/v1/auth/csrf",
      "/api/v1/auth/logout",
    ]);
    expect(fetcher.mock.calls[1][1]).toMatchObject({
      credentials: "same-origin",
      headers: { "X-CSRFToken": "antes" },
    });
    expect(fetcher.mock.calls[3][1]?.headers).toMatchObject({
      "X-CSRFToken": "despues",
    });
  });
  it("solo invalida identidad por sesión ausente/caducada, no por permisos ni CSRF", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const client = new ApiClient(fetcher);
    const lost = vi.fn();
    client.onSessionLost = lost;
    for (const code of [
      "permission_denied",
      "csrf_failed",
      "authentication_failed",
    ]) {
      fetcher.mockResolvedValueOnce(json({ code }, 403));
      await expect(createAuthApi(client).me()).rejects.toMatchObject({ code });
    }
    expect(lost).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(json({ code: "session_expired" }, 403));
    await expect(createAuthApi(client).me()).rejects.toMatchObject({
      code: "session_expired",
    });
    expect(lost).toHaveBeenCalledOnce();
  });
  it("al fallar CSRF no repite una mutación; pide token nuevo en el siguiente intento explícito", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ csrf_token: "a" }))
      .mockResolvedValueOnce(json({ code: "csrf_failed" }, 403))
      .mockResolvedValueOnce(json({ csrf_token: "b" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const client = new ApiClient(fetcher);
    await expect(createAuthApi(client).logout()).rejects.toMatchObject({
      code: "csrf_failed",
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    await createAuthApi(client).logout();
    expect(fetcher.mock.calls[3][1]?.headers).toMatchObject({
      "X-CSRFToken": "b",
    });
  });
  it("descarta respuestas privadas pendientes después de retirar la sesión", async () => {
    let resolve!: (response: Response) => void;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const client = new ApiClient(fetcher);
    const pending = createAuthApi(client).me();
    client.clear();
    resolve(json({ private: true }));
    await expect(pending).rejects.toMatchObject({ code: "session_expired" });
  });
  it("interpreta Retry-After, indisponibilidad y conflicto con mensajes propios", async () => {
    for (const [status, code] of [
      [429, "rate_limited"],
      [503, "service_unavailable"],
      [409, "conflict"],
    ] as const) {
      const client = new ApiClient(
        vi.fn<typeof fetch>().mockResolvedValue(
          json({ code, message: "detalle interno" }, status, {
            "Retry-After": "45",
          }),
        ),
      );
      try {
        await createAuthApi(client).me();
        throw new Error("Debía fallar");
      } catch (e) {
        expect(e).toBeInstanceOf(ApiError);
        expect((e as ApiError).status).toBe(status);
        expect((e as ApiError).message).not.toContain("detalle interno");
        if (status === 429)
          expect((e as ApiError).message).toContain("45 segundos");
      }
    }
  });
  it("explica el bloqueo prolongado y el rechazo de la contraseña actual", async () => {
    expect(new ApiError(429, "rate_limited", {}, 86400).message).toContain(
      "24 horas",
    );
    const message = "Elige una contraseña distinta de la actual.";
    const client = new ApiClient(
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(json({ csrf_token: "sintetico" }))
        .mockResolvedValueOnce(
          json({ code: "validation_error", message }, 400),
        ),
    );
    await expect(
      createAuthApi(client).resetConfirm({
        token: "sintetico",
        new_password: "sintetica",
        new_password_confirm: "sintetica",
      }),
    ).rejects.toThrow(message);
  });
  it("traduce fallos de transporte a servicio no disponible", async () => {
    const client = new ApiClient(
      vi.fn<typeof fetch>().mockRejectedValue(new Error("red")),
    );
    await expect(createAuthApi(client).me()).rejects.toMatchObject({
      status: 503,
    });
  });
});
describe("enlaces y actividad", () => {
  it("retira el fragmento inmediatamente y conserva token solo en el resultado", () => {
    const replaceState = vi.fn();
    const state = { idx: 3, key: "synthetic-route" };
    expect(
      takeLinkToken(
        {
          hash: "#token=prueba%2B123",
          pathname: "/invitations/accept",
          search: "",
        },
        { replaceState, state },
      ),
    ).toBe("prueba+123");
    expect(replaceState).toHaveBeenCalledWith(state, "", "/invitations/accept");
  });
  it("no obtiene tokens de query y retira fragmentos desconocidos", () => {
    const replaceState = vi.fn();
    expect(
      takeLinkToken(
        {
          hash: "#otro=123",
          pathname: "/password-reset/confirm",
          search: "?token=no",
        },
        { replaceState },
      ),
    ).toBe("");
    expect(replaceState).toHaveBeenCalled();
  });
  it("solo envía actividad por interacción confiable, limitada por frecuencia", () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const interact = activityGate(send);
    interact(false, 0);
    expect(send).not.toHaveBeenCalled();
    interact(true, 0);
    interact(true, 100);
    expect(send).toHaveBeenCalledOnce();
    interact(true, 60_000);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
describe("orientación por facultades", () => {
  it("omite filtros vacíos para consultar todas las cuentas autorizadas", () => {
    expect(userQuery("", "", "", 1)).toBe("?page=1");
    expect(userQuery("nombre", "active", "a", 2)).toBe(
      "?search=nombre&status=active&scope_id=a&page=2",
    );
  });
  const me = {
    capabilities: [
      { capability: "accounts.read", scope_id: "a", resource_id: null },
      { capability: "masters.edit", scope_id: "a", resource_id: "maestra" },
    ],
  } as Me;
  it("no equipara administración con delegación ni lectura de maestras", () => {
    expect(can(me, "accounts.read", "a")).toBe(true);
    expect(can(me, "accounts.read", "b")).toBe(false);
    expect(can(me, "capabilities.grant")).toBe(false);
    expect(can(me, "masters.read", "a", "maestra")).toBe(false);
    expect(can(me, "masters.edit", "a", "maestra")).toBe(true);
  });
});
