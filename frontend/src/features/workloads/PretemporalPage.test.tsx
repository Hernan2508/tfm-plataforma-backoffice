// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import * as client from "./client";
import PretemporalPage from "./PretemporalPage";
import { PretemporalUpload } from "./PretemporalUpload";

const load: client.Load = {
  id: "00000000-0000-4000-8000-000000000001",
  filename: "synthetic.zip",
  created_at: "2026-11-05T08:00:00Z",
  files: 2,
  omitted_records: 25,
  counts: { pendientes: 1, recepcionados: 1, otros: 0 },
  headers: ["Ticket", "estado", "requerimiento"],
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function mockDialog() {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
}
it("selects a load and filters by category and Ticket without exposing other fields in the table", async () => {
  mockDialog();
  const classify = vi.spyOn(client, "classify");
  vi.spyOn(client, "loads").mockResolvedValue({ count: 1, results: [load] });
  const rows = vi.spyOn(client, "rows").mockResolvedValue({
    batch: load,
    count: 1,
    results: [
      {
        position: 1,
        ticket: "SYN-1",
        category: "recepcionados",
        source_file: "synthetic.csv",
        source_row: 2,
        values: ["SYN-1", "Recepcionado", ""],
      },
    ],
  });
  render(
    <MemoryRouter>
      <PretemporalPage />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole("button", { name: /synthetic.zip/ }));
  expect(await screen.findByText("SYN-1")).toBeTruthy();
  expect(classify).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: /Generar/ })).toBeNull();
  expect(
    screen.getByText(/Se omitieron 25 registros con requerimiento vacío/),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Pendientes/ }));
  await waitFor(() =>
    expect(rows).toHaveBeenLastCalledWith(
      load.id,
      "pendientes",
      "",
      1,
      expect.any(AbortSignal),
    ),
  );
  fireEvent.change(screen.getByLabelText("Buscar por Ticket"), {
    target: { value: "SYN-1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Buscar" }));
  await waitFor(() =>
    expect(rows).toHaveBeenLastCalledWith(
      load.id,
      "pendientes",
      "SYN-1",
      1,
      expect.any(AbortSignal),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Ver registro 1" }));
  const detail = screen.getByRole("dialog", { name: "Detalle del registro 1" });
  expect(detail.classList.contains("pretemporal-record-modal")).toBe(true);
  expect(within(detail).getByText("synthetic.csv")).toBeTruthy();
  expect(within(detail).getByText("Fila 2")).toBeTruthy();
  expect(
    within(detail)
      .getAllByRole("term")
      .map((term) => term.textContent),
  ).toEqual(load.headers);
});
it("renders grouped errors and permits correction without announcing a successful load", async () => {
  mockDialog();
  const loaded = vi.fn();
  vi.spyOn(client, "upload").mockResolvedValue({
    batch: null,
    records: 100,
    reused: false,
    errors: [
      {
        code: "ticket_required",
        message: "Ticket es obligatorio.",
        count: 100,
        examples: [{ file: "synthetic.csv", row: 2 }],
      },
    ],
  });
  render(<PretemporalUpload onClose={vi.fn()} onLoaded={loaded} />);
  fireEvent.change(screen.getByLabelText(/Archivo ZIP/), {
    target: { files: [new File(["synthetic"], "synthetic.zip")] },
  });
  fireEvent.click(screen.getByRole("button", { name: "Subir archivo" }));
  expect(await screen.findByText("No se guardó ninguna carga")).toBeTruthy();
  expect(screen.getByText("100 registros")).toBeTruthy();
  expect(loaded).not.toHaveBeenCalled();
});
it("rejects wrong file types before calling the API", async () => {
  mockDialog();
  const upload = vi.spyOn(client, "upload");
  render(<PretemporalUpload onClose={vi.fn()} onLoaded={vi.fn()} />);
  fireEvent.change(screen.getByLabelText(/Archivo ZIP/), {
    target: { files: [new File(["synthetic"], "wrong.csv")] },
  });
  fireEvent.click(screen.getByRole("button", { name: "Subir archivo" }));
  expect(
    await screen.findByText("Selecciona un archivo .zip de hasta 16 MiB."),
  ).toBeTruthy();
  expect(upload).not.toHaveBeenCalled();
});
