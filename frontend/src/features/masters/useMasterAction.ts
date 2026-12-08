import { useLayoutEffect, useRef, useState } from "react";
import { api, ApiError, errorOf } from "../../shared/api/accessClient";
export function useMasterAction(context: string, onDenied?: () => void) {
  const current = useRef(context);
  const lock = useRef(false);
  const cancellation = useRef(new AbortController());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    current.current = context;
    cancellation.current = new AbortController();
    lock.current = false;
    setBusy(false);
    setError("");
    return () => {
      current.current = "";
      cancellation.current.abort();
    };
  }, [context]);
  async function run<T>(
    work: (ensureCurrent: () => void) => Promise<T>,
  ): Promise<T> {
    const generation = api.sessionGeneration();
    const live = () =>
      current.current === context && generation === api.sessionGeneration();
    const ensureCurrent = () => {
      if (!live()) throw new ApiError(403, "session_expired");
    };
    ensureCurrent();
    if (lock.current)
      throw new Error("Espera a que termine la operación en curso.");
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await work(ensureCurrent);
      ensureCurrent();
      return result;
    } catch (error) {
      if (live()) {
        setError(errorOf(error));
        if (error instanceof ApiError && [401, 403, 404].includes(error.status))
          onDenied?.();
      }
      throw error;
    } finally {
      if (live()) {
        lock.current = false;
        setBusy(false);
      }
    }
  }
  return {
    run,
    busy,
    error,
    get signal() {
      return cancellation.current.signal;
    },
  };
}
