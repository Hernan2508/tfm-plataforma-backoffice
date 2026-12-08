import { afterEach, expect, it, vi } from "vitest";
import { ApiClient } from "./accessClient";
afterEach(() => vi.restoreAllMocks());
it("CSRF403 renueva el token sólo al reintento explícito y conserva la generación de sesión", async () => {
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(json({ csrf_token: "first" }))
    .mockResolvedValueOnce(json({ code: "csrf_failed" }, 403))
    .mockResolvedValueOnce(json({ csrf_token: "renewed" }))
    .mockResolvedValueOnce(json({ ok: true }));
  const client = new ApiClient(fetcher);
  const generation = client.sessionGeneration();
  const body = { proposed: "Conservar" };
  await expect(
    client.request("/masters/m/conflicts/preview", "POST", body),
  ).rejects.toMatchObject({ status: 403, code: "csrf_failed" });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(client.sessionGeneration()).toBe(generation);
  await expect(
    client.request("/masters/m/conflicts/preview", "POST", body),
  ).resolves.toEqual({ ok: true });
  expect(fetcher.mock.calls.map((call) => call[0])).toEqual([
    "/api/v1/auth/csrf",
    "/api/v1/masters/m/conflicts/preview",
    "/api/v1/auth/csrf",
    "/api/v1/masters/m/conflicts/preview",
  ]);
  expect(fetcher.mock.calls[3][1].headers["X-CSRFToken"]).toBe("renewed");
  expect(fetcher.mock.calls[3][1].body).toBe(fetcher.mock.calls[1][1].body);
});
it("distingue red, tiempo agotado y respuesta del servidor sin repetir la solicitud", async () => {
  const fetcher = vi.fn().mockRejectedValue(new TypeError("offline"));
  const client = new ApiClient(fetcher);
  await expect(client.request("/jobs")).rejects.toMatchObject({
    status: 503,
    transport: "network",
    message: expect.stringContaining("conectar"),
  });
  const controller = new AbortController();
  controller.abort();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
  await expect(client.request("/jobs")).rejects.toMatchObject({
    status: 503,
    transport: "timeout",
    message: expect.stringContaining("estado"),
  });
  vi.restoreAllMocks();
  fetcher.mockResolvedValue(
    new Response(JSON.stringify({ code: "service_unavailable" }), {
      status: 503,
    }),
  );
  await expect(client.request("/jobs")).rejects.toMatchObject({
    status: 503,
    transport: undefined,
  });
  expect(fetcher).toHaveBeenCalledTimes(3);
});
it("la cancelación del usuario conserva su identidad y no se presenta como fallo de red", async () => {
  const controller = new AbortController();
  controller.abort(new DOMException("Cancelled", "AbortError"));
  const client = new ApiClient(
    vi.fn().mockRejectedValue(new TypeError("aborted")),
  );
  await expect(
    client.request("/jobs", "GET", undefined, controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
});
