import { expect, it, vi } from "vitest";
import { ApiClient } from "./accessClient";
class FakeXhr {
  status = 200;
  responseText = '{"ok":true}';
  timeout = 0;
  headers = new Map<string, string>();
  responseHeaders = "Content-Type: application/json\r\nRetry-After: 2";
  upload: {
    onprogress: ((event: ProgressEvent) => void) | null;
    onload: (() => void) | null;
  } = { onprogress: null, onload: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;
  listenersBeforeOpen = false;
  open = vi.fn(() => {
    this.listenersBeforeOpen = !!this.upload.onprogress && !!this.upload.onload;
  });
  setRequestHeader = (name: string, value: string) =>
    this.headers.set(name, value);
  getAllResponseHeaders = () => this.responseHeaders;
  send = vi.fn();
  abort = vi.fn(() => this.onabort?.());
  tick(loaded: number, total: number, known = true) {
    this.upload.onprogress?.({
      loaded,
      total,
      lengthComputable: known,
    } as ProgressEvent);
  }
}
function fixture() {
  const xhr = new FakeXhr();
  const fetcher = vi.fn(
    async () =>
      new Response(JSON.stringify({ csrf_token: "synthetic-csrf" }), {
        headers: { "Content-Type": "application/json" },
      }),
  );
  const client = new ApiClient(fetcher, () => xhr as unknown as XMLHttpRequest);
  return { xhr, fetcher, client };
}
it("subida conserva CSRF y multipart, registra listeners antes de open y espera la respuesta después del envío", async () => {
  const { xhr, client, fetcher } = fixture();
  const progress = vi.fn();
  const body = new FormData();
  body.set("file", new Blob(["abc"]), "synthetic.csv");
  let finished = false;
  const pending = client
    .request<{ ok: boolean }>(
      "/masters/synthetic/imports",
      "POST",
      body,
      undefined,
      progress,
    )
    .then((value) => {
      finished = true;
      return value;
    });
  await vi.waitFor(() => expect(xhr.send).toHaveBeenCalledOnce());
  expect(xhr.listenersBeforeOpen).toBe(true);
  expect(xhr.timeout).toBe(15000);
  expect(xhr.headers.get("X-CSRFToken")).toBe("synthetic-csrf");
  expect(xhr.headers.has("Content-Type")).toBe(false);
  expect(xhr.send).toHaveBeenCalledWith(body);
  xhr.tick(2, 3);
  expect(progress).toHaveBeenLastCalledWith({
    phase: "upload",
    loaded: 2,
    total: 3,
  });
  xhr.tick(3, 0, false);
  expect(progress).toHaveBeenLastCalledWith({
    phase: "upload",
    loaded: 3,
    total: null,
  });
  xhr.upload.onload?.();
  expect(progress).toHaveBeenLastCalledWith({
    phase: "processing",
    loaded: 0,
    total: null,
  });
  expect(finished).toBe(false);
  xhr.onload?.();
  expect(await pending).toEqual({ ok: true });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(xhr.upload.onprogress).toBeNull();
});
it.each([
  [400, "validation_failed"],
  [403, "csrf_failed"],
  [401, "not_authenticated"],
  [429, "rate_limited"],
] as const)(
  "subida conserva error HTTP %s, campos y Retry-After sin repetir mutación",
  async (status, code) => {
    const { xhr, client } = fixture();
    const lost = vi.fn();
    client.onSessionLost = lost;
    const pending = client.request(
      "/upload",
      "POST",
      new FormData(),
      undefined,
      vi.fn(),
    );
    const rejected = expect(pending).rejects.toMatchObject({
      status,
      code,
      retryAfter: 2,
      fields: { file: ["Sintético"] },
    });
    await vi.waitFor(() => expect(xhr.send).toHaveBeenCalledOnce());
    xhr.status = status;
    xhr.responseText = JSON.stringify({
      code,
      fields: { file: ["Sintético"] },
    });
    xhr.onload?.();
    await rejected;
    expect(xhr.send).toHaveBeenCalledOnce();
    expect(lost).toHaveBeenCalledTimes(code === "not_authenticated" ? 1 : 0);
  },
);
it.each(["abort", "generation"])(
  "no envía si el observador inicial cambia %s",
  async (kind) => {
    const { xhr, client } = fixture();
    const controller = new AbortController();
    const pending = client.request(
      "/upload",
      "POST",
      new FormData(),
      controller.signal,
      () => {
        if (kind === "abort") controller.abort();
        else client.clear();
      },
    );
    await expect(pending).rejects.toMatchObject(
      kind === "abort" ? { name: "AbortError" } : { code: "session_expired" },
    );
    expect(xhr.send).not.toHaveBeenCalled();
    expect(xhr.upload.onprogress).toBeNull();
  },
);
it("cancela subida, limpia callbacks y rechaza respuesta de una generación anterior", async () => {
  const first = fixture();
  const controller = new AbortController();
  const progress = vi.fn();
  const aborted = first.client.request(
    "/upload",
    "POST",
    new FormData(),
    controller.signal,
    progress,
  );
  const failure = expect(aborted).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(first.xhr.send).toHaveBeenCalledOnce());
  controller.abort();
  await failure;
  const count = progress.mock.calls.length;
  first.xhr.tick(10, 10);
  expect(progress).toHaveBeenCalledTimes(count);
  const next = fixture();
  const staleProgress = vi.fn();
  const stale = next.client.request(
    "/upload",
    "POST",
    new FormData(),
    undefined,
    staleProgress,
  );
  const staleFailure = expect(stale).rejects.toMatchObject({
    code: "session_expired",
  });
  await vi.waitFor(() => expect(next.xhr.send).toHaveBeenCalledOnce());
  next.client.clear();
  const previous = staleProgress.mock.calls.length;
  next.xhr.tick(2, 3);
  next.xhr.onload?.();
  await staleFailure;
  expect(staleProgress).toHaveBeenCalledTimes(previous);
});
it.each(["timeout", "network"])(
  "%s de subida conserva error recuperable sin reintento",
  async (kind) => {
    const { xhr, client } = fixture();
    const pending = client.request(
      "/upload",
      "POST",
      new FormData(),
      undefined,
      vi.fn(),
    );
    const failure = expect(pending).rejects.toMatchObject({ status: 503 });
    await vi.waitFor(() => expect(xhr.send).toHaveBeenCalledOnce());
    if (kind === "timeout") xhr.ontimeout?.();
    else xhr.onerror?.();
    await failure;
    expect(xhr.send).toHaveBeenCalledOnce();
  },
);
it.each(["known", "unknown", "compressed"])(
  "descarga mide bytes con total %s y conserva el blob",
  async (kind) => {
    const fetcher = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([1, 2]));
              controller.enqueue(new Uint8Array([3, 4, 5]));
              controller.close();
            },
          }),
          {
            headers: {
              "Content-Type": "application/octet-stream",
              ...(kind === "unknown" ? {} : { "Content-Length": "5" }),
              ...(kind === "compressed" ? { "Content-Encoding": "gzip" } : {}),
            },
          },
        ),
    );
    const client = new ApiClient(fetcher);
    const progress = vi.fn();
    const blob = await client.download("/export", undefined, progress);
    expect(blob.size).toBe(5);
    expect(progress).toHaveBeenLastCalledWith({
      phase: "download",
      loaded: 5,
      total: kind === "known" ? 5 : null,
    });
  },
);
it.each(["abort", "generation"])(
  "descarga descarta datos y callbacks al cambiar %s",
  async (kind) => {
    const fetcher = vi.fn(
      async () =>
        new Response(new Uint8Array([1, 2, 3]), {
          headers: { "Content-Length": "3" },
        }),
    );
    const client = new ApiClient(fetcher);
    const controller = new AbortController();
    const progress = vi.fn((value) => {
      if (value.phase === "download") {
        if (kind === "abort") controller.abort();
        else client.clear();
      }
    });
    await expect(
      client.download("/export", controller.signal, progress),
    ).rejects.toMatchObject(
      kind === "abort" ? { name: "AbortError" } : { code: "session_expired" },
    );
    expect(progress).toHaveBeenCalledTimes(2);
  },
);
it("un observador fallido no repite ni invalida una descarga", async () => {
  const fetcher = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));
  const client = new ApiClient(fetcher);
  expect(
    (
      await client.download("/export", undefined, () => {
        throw new Error("Observer failed");
      })
    ).size,
  ).toBe(3);
  expect(fetcher).toHaveBeenCalledOnce();
});
