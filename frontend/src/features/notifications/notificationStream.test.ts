import { expect, it, vi } from "vitest";
import { consumeNotificationStream } from "./notificationStream";
function response(parts: string[]) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const part of parts)
          controller.enqueue(new TextEncoder().encode(part));
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream; charset=utf-8" } },
  );
}
it("ensambla frames parciales, ignora heartbeats y emite sólo señales tipadas", async () => {
  const changed = vi.fn();
  const revoked = vi.fn();
  await consumeNotificationStream(
    response([
      ": heartbeat\r\n\r\nevent: inbox.",
      'changed\r\ndata: {"cursor":"opaque","reset":true}\r\n\r\nevent: access.revoked\ndata: {}\n\n',
    ]),
    changed,
    revoked,
  );
  expect(changed).toHaveBeenCalledExactlyOnceWith({
    cursor: "opaque",
    reset: true,
  });
  expect(revoked).toHaveBeenCalledTimes(1);
});
it("rechaza payload ajeno al contrato sin reflejar datos privados", async () => {
  const changed = vi.fn();
  await expect(
    consumeNotificationStream(
      response([
        'event: inbox.changed\ndata: {"cursor":"c","reset":false,"private":"NO MOSTRAR"}\n\n',
      ]),
      changed,
      vi.fn(),
    ),
  ).rejects.toMatchObject({ code: "validation_error" });
  expect(changed).not.toHaveBeenCalled();
  await expect(
    consumeNotificationStream(
      response(["data: " + "x".repeat(5000) + "\n"]),
      changed,
      vi.fn(),
    ),
  ).rejects.toMatchObject({ code: "validation_error" });
});
