export type TransferProgress = {
  phase: "upload" | "download" | "processing" | "preparing";
  loaded: number;
  total: number | null;
};
export type ProgressListener = (progress: TransferProgress) => void;
export function uploadResponse({
  url,
  method,
  body,
  headers,
  signal,
  onProgress,
  createXhr,
  isCurrent,
}: {
  url: string;
  method: string;
  body: FormData;
  headers: Record<string, string>;
  signal?: AbortSignal;
  onProgress: ProgressListener;
  createXhr: () => XMLHttpRequest;
  isCurrent: () => boolean;
}): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = createXhr();
    let settled = false;
    const finish = (error?: unknown, response?: Response) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", abort);
      xhr.onload = xhr.onerror = xhr.ontimeout = xhr.onabort = null;
      xhr.upload.onprogress = xhr.upload.onload = null;
      if (error) reject(error);
      else resolve(response!);
    };
    const abort = () => {
      xhr.abort();
      finish(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    if (signal?.aborted) {
      finish(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    xhr.upload.onprogress = (event) => {
      if (!settled)
        onProgress({
          phase: "upload",
          loaded: event.loaded,
          total: event.lengthComputable && event.total > 0 ? event.total : null,
        });
    };
    xhr.upload.onload = () => {
      if (!settled) onProgress({ phase: "processing", loaded: 0, total: null });
    };
    xhr.onload = () => {
      try {
        const responseHeaders = new Headers();
        for (const line of xhr
          .getAllResponseHeaders()
          .trim()
          .split(/[\r\n]+/)) {
          const split = line.indexOf(":");
          if (split > 0)
            responseHeaders.append(
              line.slice(0, split).trim(),
              line.slice(split + 1).trim(),
            );
        }
        finish(
          undefined,
          new Response(xhr.status === 204 ? null : xhr.responseText, {
            status: xhr.status,
            headers: responseHeaders,
          }),
        );
      } catch (error) {
        finish(error);
      }
    };
    xhr.onerror = () => finish(new TypeError("Transfer failed"));
    xhr.ontimeout = () =>
      finish(new DOMException("Transfer timed out", "TimeoutError"));
    xhr.onabort = () =>
      finish(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    xhr.open(method, url);
    xhr.timeout = 15_000;
    for (const [name, value] of Object.entries(headers))
      xhr.setRequestHeader(name, value);
    signal?.addEventListener("abort", abort, { once: true });
    try {
      onProgress({ phase: "upload", loaded: 0, total: null });
      if (!settled && isCurrent()) xhr.send(body);
      else finish(new Error("Transfer cancelled"));
    } catch (error) {
      finish(error);
    }
  });
}
