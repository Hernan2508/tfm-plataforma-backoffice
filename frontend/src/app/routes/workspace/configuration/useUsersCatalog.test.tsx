// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useUsersCatalog } from "./useUsersCatalog";
import { catalogApi } from "../../../../features/catalog/api";
import { api } from "../../../../shared/api/accessClient";
import { organizationMe } from "../../../../features/accounts/organizationFixtures";
import { syntheticMaster } from "../../../../features/masters/testFixtures";
const me = {
  ...organizationMe,
  capabilities: [
    { ...organizationMe.capabilities[0], capability: "masters.read" as const },
  ],
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it("comparte una consulta completa y revalida las responsabilidades tras el cambio", async () => {
  const read = vi
    .spyOn(catalogApi, "masters")
    .mockResolvedValue({ results: [syntheticMaster] });
  const { result } = renderHook(() => useUsersCatalog(me));
  await waitFor(() => expect(result.current.projection.busy).toBe(false));
  await act(async () => {
    await Promise.all([result.current.load(), result.current.load()]);
  });
  expect(read).toHaveBeenCalledTimes(1);
  read.mockResolvedValue({
    results: [{ ...syntheticMaster, responsible: null }],
  });
  act(() => result.current.reload());
  await waitFor(() =>
    expect(result.current.projection.masters[0]?.responsible).toBeNull(),
  );
  expect(read).toHaveBeenCalledTimes(2);
});
it("limpia catálogo ante cambio de sesión y descarta la respuesta anterior", async () => {
  let finish!: (value: { results: (typeof syntheticMaster)[] }) => void;
  vi.spyOn(catalogApi, "masters")
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue({ results: [] });
  const { result, rerender } = renderHook(() => useUsersCatalog(me));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  act(() => {
    api.clear();
    rerender();
  });
  await waitFor(() => expect(result.current.projection.busy).toBe(false));
  await act(async () => finish({ results: [syntheticMaster] }));
  expect(result.current.projection.masters).toEqual([]);
});
