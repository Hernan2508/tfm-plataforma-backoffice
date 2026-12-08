// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TransferStatus } from "./TransferStatus";
afterEach(cleanup);
it("presenta porcentaje sólo con total conocido y separa subida de procesamiento", () => {
  const view = render(
    <TransferStatus progress={{ phase: "upload", loaded: 25, total: 100 }} />,
  );
  expect(screen.getByText(/25%/)).toBeTruthy();
  expect(screen.getByRole("progressbar").getAttribute("value")).toBe("25");
  view.rerender(
    <TransferStatus progress={{ phase: "upload", loaded: 25, total: null }} />,
  );
  expect(screen.queryByText(/25%/)).toBeNull();
  expect(screen.getByRole("progressbar").getAttribute("value")).toBeNull();
  expect(screen.getByText(/total no disponible/)).toBeTruthy();
  view.rerender(
    <TransferStatus
      progress={{ phase: "processing", loaded: 0, total: null }}
    />,
  );
  expect(screen.getByRole("status").textContent).toBe(
    "Procesando en el servidor",
  );
  expect(
    screen.getByText(/no acredita el procesamiento completo/),
  ).toBeTruthy();
  expect(screen.getByRole("progressbar").getAttribute("value")).toBeNull();
});
