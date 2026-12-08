import { api, ApiError } from "../../shared/api/accessClient";
import { abortableDelay, waitForVisible } from "../../shared/api/asyncControl";
import { notificationsApi } from "./api";
import { consumeNotificationStream } from "./notificationStream";
const retryDelay = (error: unknown) =>
  error instanceof ApiError &&
  Number.isFinite(error.retryAfter) &&
  error.retryAfter > 0
    ? Math.min(2_147_483_647, error.retryAfter * 1000)
    : 0;

export function watchNotificationUpdates(
  refresh: () => Promise<void>,
  onRevoked: () => void,
) {
  const lifetime = new AbortController();
  const signal = AbortSignal.any([lifetime.signal, api.sessionSignal()]);
  const generation = api.sessionGeneration();
  let connection: AbortController | undefined;
  let cursor: string | undefined;
  let candidate: string | undefined;
  let dirty = false;
  let pending: Promise<void> | undefined;
  const live = () => !signal.aborted && generation === api.sessionGeneration();
  const revoke = () => {
    if (live()) onRevoked();
    lifetime.abort();
  };
  const flush = () => {
    if (pending || !live()) return;
    pending = Promise.resolve()
      .then(async () => {
        while (dirty && live()) {
          await waitForVisible(signal);
          if (!live()) break;
          dirty = false;
          const applied = candidate;
          await refresh();
          if (live()) cursor = applied;
        }
      })
      .catch((error) => {
        if (error instanceof ApiError && [401, 403].includes(error.status))
          revoke();
      })
      .finally(() => {
        pending = undefined;
      });
  };
  const changed = (next: string) => {
    if (live()) {
      candidate = next;
      dirty = true;
      flush();
    }
  };
  const visibility = () => {
    if (document.visibilityState === "hidden") connection?.abort();
  };
  document.addEventListener("visibilitychange", visibility);
  const check = async () => {
    const result = await notificationsApi.changes(cursor, signal);
    if (!live()) return;
    if (
      typeof result.cursor !== "string" ||
      !result.cursor.length ||
      result.cursor.length > 1024 ||
      typeof result.changed !== "boolean" ||
      typeof result.reset !== "boolean"
    )
      throw new ApiError(400, "validation_error");
    if (result.changed || result.reset) {
      changed(result.cursor);
      await pending;
    } else cursor = result.cursor;
  };
  void (async () => {
    let delay = 1_000;
    while (live()) {
      try {
        await waitForVisible(signal);
        if (!live()) break;
        if (!cursor) await check();
        await waitForVisible(signal);
        if (!live()) break;
        connection = new AbortController();
        const streamSignal = AbortSignal.any([signal, connection.signal]);
        const response = await notificationsApi.events(cursor, streamSignal);
        await consumeNotificationStream(
          response,
          (event) => changed(event.cursor),
          revoke,
        );
        await pending;
        delay = 1_000;
      } catch (error) {
        if (!live()) break;
        if (document.visibilityState === "hidden") continue;
        if (error instanceof ApiError && [401, 403].includes(error.status)) {
          revoke();
          break;
        }
        if (error instanceof ApiError && error.status === 400)
          cursor = undefined;
        delay = Math.max(
          Math.min(120_000, Math.max(30_000, delay * 2)),
          retryDelay(error),
        );
        try {
          await check();
        } catch (fallbackError) {
          if (
            fallbackError instanceof ApiError &&
            [401, 403].includes(fallbackError.status)
          ) {
            revoke();
            break;
          }
          delay = Math.max(delay, retryDelay(fallbackError));
        }
      }
      if (live()) await abortableDelay(delay, signal);
    }
  })()
    .catch(() => {})
    .finally(() =>
      document.removeEventListener("visibilitychange", visibility),
    );
  return () => {
    lifetime.abort();
    connection?.abort();
    document.removeEventListener("visibilitychange", visibility);
  };
}
