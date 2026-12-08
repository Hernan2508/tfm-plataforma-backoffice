import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, ApiError, errorOf } from "../api/accessClient";
type LoadResult<T> = {
  generation: number;
  key: string;
  context?: string;
  dataKey?: string;
  data?: T;
  error: string;
  busy: boolean;
  denied?: boolean;
  status?: number;
};
// One result per query family, in memory only; navigation can revalidate it.
const retained = new Map<string, LoadResult<unknown>>();
let retainedGeneration = api.sessionGeneration();
export function useLoadRetentionBoundary(context: string) {
  useLayoutEffect(() => {
    retained.clear();
    return () => {
      retained.clear();
    };
  }, [context]);
}
function familyOf(key: string) {
  try {
    const parsed: unknown = JSON.parse(key);
    return Array.isArray(parsed) ? String(parsed[0]) : key;
  } catch {
    return key;
  }
}
export function useLoad<T>(
  key: string,
  load: (signal: AbortSignal) => Promise<T>,
  options?: { preserveDataWithin: string; discardStatuses?: number[] },
) {
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);
  const context = options?.preserveDataWithin;
  const discardKey = JSON.stringify(options?.discardStatuses ?? []);
  const family = familyOf(key);
  if (retainedGeneration !== api.sessionGeneration()) {
    retained.clear();
    retainedGeneration = api.sessionGeneration();
  }
  if (context !== undefined && retained.get(family)?.context !== context)
    retained.delete(family);
  const [version, setVersion] = useState(0);
  const requestKey = JSON.stringify([key, version, context]);
  const [result, setResult] = useState<LoadResult<T> | undefined>(() =>
    context === undefined
      ? undefined
      : (retained.get(family) as LoadResult<T> | undefined),
  );
  useEffect(() => {
    const generation = api.sessionGeneration();
    const controller = new AbortController();
    setResult((previous) => ({
      key: requestKey,
      generation,
      context,
      error: "",
      busy: true,
      ...(context !== undefined && previous?.context === context
        ? { data: previous.data, dataKey: previous.dataKey }
        : {}),
    }));
    const loadCurrent = loadRef.current;
    void (async () => {
      controller.signal.throwIfAborted();
      return loadCurrent(controller.signal);
    })()
      .then((data) => {
        if (
          !controller.signal.aborted &&
          generation === api.sessionGeneration()
        ) {
          const next: LoadResult<T> = {
            key: requestKey,
            generation,
            context,
            dataKey: requestKey,
            data,
            error: "",
            busy: false,
          };
          if (context !== undefined) {
            retained.set(family, next);
            while (retained.size > 8)
              retained.delete(retained.keys().next().value!);
          }
          setResult(next);
        }
      })
      .catch((error) => {
        const discard =
          error instanceof ApiError &&
          [401, 403, ...(JSON.parse(discardKey) as number[])].includes(
            error.status,
          );
        if (
          !controller.signal.aborted &&
          error instanceof ApiError &&
          [401, 403].includes(error.status)
        )
          retained.clear();
        else if (!controller.signal.aborted && discard) retained.delete(family);
        if (
          !controller.signal.aborted &&
          generation === api.sessionGeneration()
        )
          setResult((previous) => ({
            key: requestKey,
            generation,
            context,
            error: errorOf(error),
            busy: false,
            denied:
              error instanceof ApiError && [401, 403].includes(error.status),
            status: error instanceof ApiError ? error.status : undefined,
            ...(context !== undefined &&
            previous?.context === context &&
            !discard
              ? { data: previous.data, dataKey: previous.dataKey }
              : {}),
          }));
      });
    return () => controller.abort();
  }, [requestKey, context, family, discardKey]);
  const current = result?.key === requestKey;
  const visible =
    result?.generation === api.sessionGeneration() &&
    (current || (context !== undefined && result?.context === context))
      ? result
      : undefined;
  return {
    data: visible?.data,
    error: current ? result.error : "",
    busy: current ? result.busy : true,
    denied: current && result.denied === true,
    status: current ? result.status : undefined,
    previous: visible?.data !== undefined && visible.dataKey !== requestKey,
    reload: () => setVersion((value) => value + 1),
  };
}
