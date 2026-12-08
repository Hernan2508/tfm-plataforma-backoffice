import { expect, it, vi } from "vitest";
import { ApiClient } from "./accessClient";
it("stream usa cookies/no-store y su señal se cancela al retirar la sesión sin actividad ni CSRF", async () => {
  const response = new Response(": heartbeat\n\n", {
    headers: { "Content-Type": "text/event-stream" },
  });
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);
  const client = new ApiClient(fetcher);
  expect(
    await client.stream(
      "/notifications/events?cursor=opaque",
      client.sessionSignal(),
    ),
  ).toBe(response);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][0]).toBe(
    "/api/v1/notifications/events?cursor=opaque",
  );
  expect(fetcher.mock.calls[0][1]).toMatchObject({
    credentials: "same-origin",
    cache: "no-store",
    method: "GET",
    headers: { Accept: "text/event-stream" },
  });
  const signal = fetcher.mock.calls[0][1]!.signal!;
  expect(signal.aborted).toBe(false);
  client.clear();
  expect(signal.aborted).toBe(true);
  expect(client.sessionSignal().aborted).toBe(false);
});
