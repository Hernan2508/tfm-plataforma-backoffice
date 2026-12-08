// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useMasterAction } from "./useMasterAction";
afterEach(cleanup);
it("retira la señal del contexto anterior y la del desmontaje", () => {
  const { result, rerender, unmount } = renderHook(
    ({ context }) => useMasterAction(context),
    { initialProps: { context: "a" } },
  );
  const old = result.current.signal;
  expect(old.aborted).toBe(false);
  act(() => rerender({ context: "b" }));
  expect(old.aborted).toBe(true);
  const next = result.current.signal;
  expect(next.aborted).toBe(false);
  unmount();
  expect(next.aborted).toBe(true);
});
