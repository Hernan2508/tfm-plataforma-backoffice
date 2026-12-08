// @vitest-environment jsdom
import { act, renderHook, cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useMasterGridBuffer } from "./useMasterGridBuffer";
const fields = [
  {
    id: "code",
    label: "Código",
    source_name: "Codigo",
    is_key: true,
    retired: false,
  },
  {
    id: "period",
    label: "Periodo",
    source_name: "Periodo",
    is_key: false,
    retired: false,
  },
];
afterEach(cleanup);
it("limita el historial a cien operaciones locales y una edición nueva invalida rehacer", () => {
  const { result } = renderHook(() =>
    useMasterGridBuffer(fields, [{ id: "row", values: { code: "0" } }], false),
  );
  act(() => {
    for (let index = 1; index <= 105; index++)
      result.current.setValue("row", "code", String(index));
  });
  act(() => {
    for (let index = 0; index < 110; index++) result.current.undo();
  });
  expect(result.current.snapshot().updates[0].values.code).toBe("5");
  act(() => result.current.setValue("row", "code", "nuevo"));
  act(() => result.current.redo());
  expect(result.current.snapshot().updates[0].values.code).toBe("nuevo");
});
it("agrupa la escritura, cancela sin perder rehacer y trata el pegado como una operación", () => {
  const { result } = renderHook(() =>
    useMasterGridBuffer(fields, [{ id: "row", values: { code: "A" } }], false),
  );
  act(() => {
    result.current.beginEdit();
    result.current.setValue("row", "code", "B");
    result.current.setValue("row", "code", "BC");
    result.current.endEdit();
  });
  act(() => result.current.undo());
  expect(result.current.snapshot().updates).toEqual([]);
  act(() => {
    result.current.beginEdit();
    result.current.setValue("row", "code", "X");
    result.current.endEdit(true);
  });
  act(() => result.current.redo());
  expect(result.current.snapshot().updates[0].values.code).toBe("BC");
  act(() =>
    result.current.setValues([{ id: "row", fieldId: "code", value: "Pegado" }]),
  );
  act(() => result.current.undo());
  expect(result.current.snapshot().updates[0].values.code).toBe("BC");
});
it("conserva cambios pendientes al refrescar y limpia rehacer al cambiar de página estando limpio", () => {
  const rows = [{ id: "row", values: { code: "A" } }];
  const { result, rerender } = renderHook(
    ({ baseline }) => useMasterGridBuffer(fields, rows, false, baseline),
    { initialProps: { baseline: "one" } },
  );
  act(() => result.current.setValue("row", "code", "B"));
  rerender({ baseline: "refresh" });
  expect(result.current.snapshot().updates[0].values.code).toBe("B");
  act(() => result.current.undo());
  rerender({ baseline: "two" });
  act(() => result.current.redo());
  expect(result.current.snapshot().updates).toEqual([]);
});
it("rechaza fila501 conservando exactamente las500 ya preparadas", () => {
  const { result } = renderHook(() => useMasterGridBuffer(fields, [], false));
  act(() => {
    for (let index = 0; index < 500; index++)
      expect(result.current.add()).toBeTruthy();
  });
  act(() => {
    expect(result.current.add()).toBeUndefined();
  });
  expect(result.current.snapshot().creates).toHaveLength(500);
  expect(
    new Set(result.current.snapshot().creates.map((row) => row.id)).size,
  ).toBe(500);
});
it("un pegado de501filas no aplica parcialmente las primeras500", () => {
  const rows = Array.from({ length: 501 }, (_, index) => ({
    id: String(index),
    values: { code: "original" },
  }));
  const { result } = renderHook(() => useMasterGridBuffer(fields, rows, false));
  act(() => {
    expect(
      result.current.setValues(
        rows.map((row) => ({ id: row.id, fieldId: "code", value: "nuevo" })),
      ),
    ).toBe(false);
  });
  expect(result.current.dirty).toBe(false);
  expect(result.current.snapshot().updates).toEqual([]);
});
it("conserva cadenas vacías distintas de null y Escape puede restaurar ausencia sin generar cambio", () => {
  const { result } = renderHook(() =>
    useMasterGridBuffer(fields, [{ id: "row", values: { code: null } }], false),
  );
  act(() => {
    result.current.setValue("row", "code", "");
  });
  expect(result.current.snapshot().updates[0].values.code).toBe("");
  act(() => {
    result.current.setValue("row", "code", null);
  });
  expect(result.current.dirty).toBe(false);
  act(() => {
    expect(result.current.setValue("row", "period", "otro")).toBe(false);
  });
  expect(result.current.dirty).toBe(false);
});
