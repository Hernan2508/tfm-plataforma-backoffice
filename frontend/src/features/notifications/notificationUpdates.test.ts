// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, ApiError } from "../../shared/api/accessClient";
import { notificationsApi } from "./api";
import { watchNotificationUpdates } from "./notificationUpdates";
let stop: (() => void) | undefined;
let controllers: ReadableStreamDefaultController<Uint8Array>[];
beforeEach(() => {
  vi.useFakeTimers();
  controllers = [];
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.spyOn(notificationsApi, "changes").mockResolvedValue({
    cursor: "initial",
    changed: false,
    reset: false,
  });
  vi.spyOn(notificationsApi, "events").mockImplementation(
    async (_cursor, signal) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controllers.push(controller);
            signal.addEventListener(
              "abort",
              () => controller.error(signal.reason),
              { once: true },
            );
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
  );
});
afterEach(async () => {
  stop?.();
  stop = undefined;
  api.clear();
  await vi.advanceTimersByTimeAsync(0);
  vi.restoreAllMocks();
  vi.useRealTimers();
});
const tick = () => vi.advanceTimersByTimeAsync(0);
function send(data: string) {
  controllers.at(-1)!.enqueue(new TextEncoder().encode(data));
}
it("no abre un stream si la pestaña se oculta mientras obtiene el cursor inicial", async () => {
  let finish!: (
    value: Awaited<ReturnType<typeof notificationsApi.changes>>,
  ) => void;
  vi.mocked(notificationsApi.changes).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const visibility = vi.mocked(
    Object.getOwnPropertyDescriptor(document, "visibilityState")!.get!,
  );
  stop = watchNotificationUpdates(
    vi.fn().mockResolvedValue(undefined),
    vi.fn(),
  );
  await tick();
  visibility.mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  finish({ cursor: "initial", changed: false, reset: false });
  await tick();
  expect(notificationsApi.events).not.toHaveBeenCalled();
  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  await tick();
  expect(notificationsApi.events).toHaveBeenCalledTimes(1);
});
it("agrupa señales, reconsulta la bandeja y reconecta usando el cursor aplicado", async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  stop = watchNotificationUpdates(refresh, vi.fn());
  await tick();
  send(
    'event: inbox.changed\ndata: {"cursor":"a","reset":false}\n\nevent: inbox.changed\ndata: {"cursor":"b","reset":true}\n\n',
  );
  await tick();
  expect(refresh).toHaveBeenCalledTimes(1);
  controllers.at(-1)!.close();
  await tick();
  await vi.advanceTimersByTimeAsync(1000);
  expect(notificationsApi.events).toHaveBeenLastCalledWith(
    "b",
    expect.any(AbortSignal),
  );
});
it("cierra al ocultarse o cambiar de sesión y no acepta señales antiguas", async () => {
  const visibility = vi.mocked(
    Object.getOwnPropertyDescriptor(document, "visibilityState")!.get!,
  );
  const refresh = vi.fn();
  stop = watchNotificationUpdates(refresh, vi.fn());
  await tick();
  const first = vi.mocked(notificationsApi.events).mock.calls[0][1];
  visibility.mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  await tick();
  expect(first.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(notificationsApi.events).toHaveBeenCalledTimes(1);
  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  await tick();
  expect(notificationsApi.events).toHaveBeenCalledTimes(2);
  const second = vi.mocked(notificationsApi.events).mock.calls[1][1];
  api.clear();
  await tick();
  expect(second.aborted).toBe(true);
  expect(refresh).not.toHaveBeenCalled();
});
it.each([45, 300])(
  "respeta Retry-After %s, usa changes como fallback y detiene acceso revocado",
  async (retryAfter) => {
    vi.mocked(notificationsApi.events).mockRejectedValueOnce(
      new ApiError(429, "rate_limited", {}, retryAfter),
    );
    vi.mocked(notificationsApi.changes)
      .mockResolvedValueOnce({ cursor: "first", changed: false, reset: false })
      .mockResolvedValue({ cursor: "fallback", changed: true, reset: true });
    const refresh = vi.fn().mockResolvedValue(undefined);
    const revoked = vi.fn();
    stop = watchNotificationUpdates(refresh, revoked);
    await tick();
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(retryAfter * 1000 - 1);
    expect(notificationsApi.events).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(notificationsApi.events).toHaveBeenCalledTimes(2);
    send("event: access.revoked\ndata: {}\n\n");
    await tick();
    expect(revoked).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(notificationsApi.events).toHaveBeenCalledTimes(2);
  },
);
