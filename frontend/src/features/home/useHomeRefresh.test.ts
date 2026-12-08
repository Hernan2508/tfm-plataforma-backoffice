// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useHomeRefresh } from "./useHomeRefresh";
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
it("actualiza visible cada minuto, limita eventos, pausa oculto/offline y limpia al salir", () => {
  vi.useFakeTimers();
  let visible = true;
  let online = true;
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() =>
    visible ? "visible" : "hidden",
  );
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  const refresh = vi.fn();
  const { result, unmount } = renderHook(() => useHomeRefresh(refresh));
  act(() => {
    vi.advanceTimersByTime(59999);
  });
  expect(refresh).not.toHaveBeenCalled();
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(result.current).toBe(1);
  visible = false;
  act(() => {
    vi.advanceTimersByTime(60000);
  });
  expect(refresh).toHaveBeenCalledTimes(1);
  visible = true;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  expect(refresh).toHaveBeenCalledTimes(2);
  online = false;
  act(() => {
    vi.advanceTimersByTime(60000);
  });
  expect(refresh).toHaveBeenCalledTimes(2);
  online = true;
  act(() => {
    window.dispatchEvent(new Event("online"));
  });
  expect(refresh).toHaveBeenCalledTimes(3);
  unmount();
  act(() => {
    vi.advanceTimersByTime(120000);
    window.dispatchEvent(new Event("focus"));
  });
  expect(refresh).toHaveBeenCalledTimes(3);
});
it("usa el callback vigente y no crea consultas sin resumen", () => {
  vi.useFakeTimers();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const first = vi.fn(),
    next = vi.fn();
  const empty = renderHook(() => useHomeRefresh());
  expect(vi.getTimerCount()).toBe(0);
  empty.unmount();
  const { rerender } = renderHook(({ callback }) => useHomeRefresh(callback), {
    initialProps: { callback: first },
  });
  rerender({ callback: next });
  act(() => {
    vi.advanceTimersByTime(60000);
  });
  expect(first).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalledTimes(1);
});
