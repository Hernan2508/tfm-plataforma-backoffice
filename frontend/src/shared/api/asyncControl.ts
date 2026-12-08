export function abortableDelay(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", abort, { once: true });
  });
}
export function waitForVisible(signal: AbortSignal) {
  signal.throwIfAborted();
  if (typeof document === "undefined" || document.visibilityState !== "hidden")
    return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      document.removeEventListener("visibilitychange", changed);
      signal.removeEventListener("abort", abort);
    };
    const changed = () => {
      if (document.visibilityState !== "hidden") {
        cleanup();
        resolve();
      }
    };
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    document.addEventListener("visibilitychange", changed);
    signal.addEventListener("abort", abort, { once: true });
  });
}
