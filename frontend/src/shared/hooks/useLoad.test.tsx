// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useLoad } from "./useLoad";
import { api, ApiError } from "../api/accessClient";

afterEach(() => {
  cleanup();
  api.clear();
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
describe("consultas ligadas a su clave", () => {
  it("recupera una lectura al volver y la retira tras 401 o nueva sesión", async () => {
    const pending = deferred<string>();
    const load = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce("resultado autorizado")
      .mockImplementationOnce(() => pending.promise)
      .mockRejectedValueOnce(new ApiError(401, "not_authenticated"));
    function View() {
      const result = useLoad('["navigation",1]', load, {
        preserveDataWithin: "actor-area-permisos",
      });
      return <span>{result.data ?? "vacío"}</span>;
    }
    const first = render(<View />);
    await screen.findByText("resultado autorizado");
    first.unmount();
    const second = render(<View />);
    expect(screen.getByText("resultado autorizado")).toBeTruthy();
    await act(async () => pending.resolve("actualizado"));
    await screen.findByText("actualizado");
    second.unmount();
    const third = render(<View />);
    await screen.findByText("vacío");
    third.unmount();
    api.clear();
    load.mockImplementation(() => new Promise(() => {}));
    render(<View />);
    expect(screen.getByText("vacío")).toBeTruthy();
  });
  it("retiene solo al filtrar en el mismo contexto; retira ante otro actor o 403", async () => {
    const second = deferred<string>();
    const load = vi
      .fn<(signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce("datos propios")
      .mockImplementationOnce(() => second.promise)
      .mockRejectedValueOnce(new ApiError(403, "permission_denied"));
    function View({ query, context }: { query: string; context: string }) {
      const result = useLoad(query, load, { preserveDataWithin: context });
      return <span>{result.data ?? "sin datos"}</span>;
    }
    const { rerender } = render(
      <View query="todo" context="actor-a-permisos-a-scope-a" />,
    );
    await screen.findByText("datos propios");
    rerender(<View query="filtro" context="actor-a-permisos-a-scope-a" />);
    expect(screen.getByText("datos propios")).toBeTruthy();
    await act(async () => second.resolve("datos filtrados"));
    await screen.findByText("datos filtrados");
    rerender(<View query="rechazo" context="actor-a-permisos-a-scope-a" />);
    await screen.findByText("sin datos");
    rerender(<View query="otro" context="actor-b-permisos-b-scope-b" />);
    expect(screen.queryByText("datos filtrados")).toBeNull();
  });
  it.each(["recurso", "filtro", "permisos"])(
    "retira datos y cancela al cambiar %s; ignora resultados fuera de orden",
    async (change) => {
      const first = deferred<string>();
      const second = deferred<string>();
      const third = deferred<string>();
      const signals: AbortSignal[] = [];
      const load = vi.fn((signal: AbortSignal) => {
        signals.push(signal);
        return [first.promise, second.promise, third.promise][
          signals.length - 1
        ];
      });
      function View({ query }: { query: string }) {
        const result = useLoad(query, load);
        return <span>{result.data ?? "sin datos"}</span>;
      }
      const { rerender, unmount } = render(<View query="inicial" />);
      await waitFor(() => expect(load).toHaveBeenCalledOnce());
      await act(async () => first.resolve("datos iniciales"));
      expect(screen.getByText("datos iniciales")).toBeTruthy();
      rerender(<View query={change} />);
      expect(screen.queryByText("datos iniciales")).toBeNull();
      await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
      expect(signals[0].aborted).toBe(true);
      rerender(<View query={change + " nuevo"} />);
      await waitFor(() => expect(load).toHaveBeenCalledTimes(3));
      await act(async () => third.resolve("datos vigentes"));
      await act(async () => second.resolve("datos anteriores tardíos"));
      expect(screen.getByText("datos vigentes")).toBeTruthy();
      expect(signals[1].aborted).toBe(true);
      unmount();
      expect(signals[2].aborted).toBe(true);
    },
  );
});
