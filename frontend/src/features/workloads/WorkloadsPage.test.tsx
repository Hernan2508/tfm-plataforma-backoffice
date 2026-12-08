// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { api, ApiError } from "../../shared/api/accessClient";
import * as client from "./client";
import * as files from "./download";
import WorkloadsPage from "./WorkloadsPage";
import {
  syntheticLoad,
  syntheticClassification,
  syntheticBatch,
} from "./testFixtures";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});

function history() {
  vi.spyOn(client, "loads").mockResolvedValue({
    count: 1,
    results: [syntheticLoad],
  });
  const detail = vi
    .spyOn(client, "classify")
    .mockResolvedValue(syntheticClassification);
  render(
    <MemoryRouter>
      <WorkloadsPage />
    </MemoryRouter>,
  );
  return detail;
}
async function openLoad() {
  const summary = await screen.findByLabelText(
    "carga-sintetica.zip · 5 de noviembre de 2026",
    { selector: "summary" },
  );
  await userEvent.click(summary);
  return summary;
}
function prepareDownloads() {
  const generate = vi
    .spyOn(client, "generate")
    .mockResolvedValue({ batch: syntheticBatch, reused: false });
  const download = vi
    .spyOn(client, "downloadBatch")
    .mockResolvedValue(new Blob(["synthetic"]));
  const save = vi.spyOn(files, "saveWorkloadFile").mockImplementation(() => {});
  return { generate, download, save };
}
it("muestra cargas previas y consulta el cruce y los grupos sólo al abrir, sin escribir ni pedir generar", async () => {
  const detail = history();
  const generate = vi.spyOn(client, "generate");
  const summary = await screen.findByLabelText(
    "carga-sintetica.zip · 5 de noviembre de 2026",
    { selector: "summary" },
  );
  expect((summary.parentElement as HTMLDetailsElement).open).toBe(false);
  expect(detail).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: /Generar|Subir/ })).toBeNull();
  await userEvent.click(summary);
  await screen.findByText("Clasificación del ZIP");
  for (const label of [
    "COM",
    "No COM",
    "Sin coincidencia",
    "Coincidencia ambigua",
  ])
    expect(screen.getByText(label)).toBeTruthy();
  expect(
    screen.getByText(
      "2 recepcionados COM disponibles para descargar por back.",
    ),
  ).toBeTruthy();
  expect(screen.getByText(/Periodo 2026-11/)).toBeTruthy();
  expect(detail).toHaveBeenCalledExactlyOnceWith(
    syntheticLoad.id,
    expect.any(AbortSignal),
  );
  const back = screen.getByLabelText("Back sintético", { selector: "summary" });
  expect((back.parentElement as HTMLDetailsElement).open).toBe(false);
  await userEvent.click(back);
  expect(screen.getByRole("cell", { name: "back-sintetico.csv" })).toBeTruthy();
  expect(generate).not.toHaveBeenCalled();
});
it("una clasificación no disponible explica la causa sin inventar ceros ni habilitar descarga", async () => {
  history().mockResolvedValue({
    ...syntheticClassification,
    source: null,
    groups: [],
    can_generate: false,
    reason: "No hay una fuente de Backs disponible.",
  });
  const generate = vi.spyOn(client, "generate");
  await openLoad();
  await screen.findByText("No hay una fuente de Backs disponible.");
  expect(screen.queryByText("Clasificación del ZIP")).toBeNull();
  expect(screen.queryByText("COM")).toBeNull();
  expect(screen.queryByRole("button", { name: /Descargar/ })).toBeNull();
  expect(generate).not.toHaveBeenCalled();
});
it("un cambio de fuente exige actualizar el cruce y otro clic antes de preparar la descarga", async () => {
  const next = {
    ...syntheticClassification,
    source: {
      ...syntheticBatch.source,
      id: "source-new",
      sha256: "c".repeat(64),
    },
  };
  const read = history()
    .mockResolvedValueOnce(syntheticClassification)
    .mockResolvedValue(next);
  const { generate, save } = prepareDownloads();
  generate.mockRejectedValueOnce(
    new ApiError(409, "conflict", {}, 0, "La fuente cambió."),
  );
  await openLoad();
  await userEvent.click(
    await screen.findByRole("button", { name: "Descargar todos los CSV" }),
  );
  await screen.findByText("La fuente cambió.");
  expect(read).toHaveBeenCalledOnce();
  expect(generate).toHaveBeenCalledOnce();
  expect(
    screen.queryByRole("button", { name: "Descargar todos los CSV" }),
  ).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Actualizar cruce" }),
  );
  const download = await screen.findByRole("button", {
    name: "Descargar todos los CSV",
  });
  expect(read).toHaveBeenCalledTimes(2);
  expect(generate).toHaveBeenCalledOnce();
  await userEvent.click(download);
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(generate.mock.calls[1][0]).toEqual({
    load_id: syntheticLoad.id,
    source: next.source,
  });
});
it("una respuesta incierta conserva el mismo cuerpo y espera reintento explícito de descarga", async () => {
  history();
  const { generate, save } = prepareDownloads();
  generate.mockRejectedValueOnce(
    new ApiError(503, "service_unavailable", {}, 0, undefined, "timeout"),
  );
  await openLoad();
  await userEvent.click(
    await screen.findByRole("button", { name: "Descargar todos los CSV" }),
  );
  const retry = await screen.findByRole("button", {
    name: "Reintentar descarga",
  });
  expect(generate).toHaveBeenCalledOnce();
  await userEvent.click(retry);
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(generate.mock.calls[1][0]).toBe(generate.mock.calls[0][0]);
});
it("prepara una sola vez al descargar CSV y reutiliza el lote para ZIP, manteniendo los grupos cerrados", async () => {
  const detail = history();
  const { generate, download, save } = prepareDownloads();
  let finish!: (result: client.BatchGeneration) => void;
  generate.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await openLoad();
  const back = await screen.findByLabelText("Back sintético", {
    selector: "summary",
  });
  expect((back.parentElement as HTMLDetailsElement).open).toBe(false);
  expect(detail).toHaveBeenCalledExactlyOnceWith(
    syntheticLoad.id,
    expect.any(AbortSignal),
  );
  expect(generate).not.toHaveBeenCalled();
  await userEvent.click(back);
  const table = within(
    screen.getByRole("table", { name: "Archivos de Back sintético" }),
  );
  const action = table.getByRole("button", {
    name: "Descargar CSV de Back sintético",
  });
  fireEvent.click(action);
  fireEvent.click(action);
  expect(generate).toHaveBeenCalledOnce();
  expect(download).not.toHaveBeenCalled();
  await act(async () => finish({ batch: syntheticBatch, reused: false }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(expect.any(Blob), "back-sintetico.csv"),
  );
  expect(generate).toHaveBeenCalledExactlyOnceWith(
    { load_id: syntheticLoad.id, source: syntheticClassification.source },
    expect.any(AbortSignal),
  );
  expect(download.mock.calls[0]).toEqual([
    syntheticBatch.id,
    syntheticBatch.groups[0].id,
    expect.any(AbortSignal),
  ]);
  await userEvent.click(
    screen.getByRole("button", { name: "Descargar todos los CSV" }),
  );
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(generate).toHaveBeenCalledOnce();
  expect(download.mock.calls[1]).toEqual([
    syntheticBatch.id,
    undefined,
    expect.any(AbortSignal),
  ]);
});
it("sin exportación permite consultar los grupos pero no preparar ni descargar archivos", async () => {
  history().mockResolvedValue({
    ...syntheticClassification,
    can_generate: false,
  });
  const { generate, download } = prepareDownloads();
  await openLoad();
  const back = await screen.findByLabelText("Back sintético", {
    selector: "summary",
  });
  await userEvent.click(back);
  expect(screen.getByRole("cell", { name: "back-sintetico.csv" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Descargar/ })).toBeNull();
  expect(generate).not.toHaveBeenCalled();
  expect(download).not.toHaveBeenCalled();
});
it("no conserva archivos ni botones cuando se deniega la lectura del cruce", async () => {
  history().mockRejectedValue(new ApiError(404, "not_found"));
  await openLoad();
  await screen.findByRole("alert");
  expect(
    screen.queryByLabelText("Back sintético", { selector: "summary" }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: /Descargar/ })).toBeNull();
});
it("una respuesta tardía de descarga tras cambiar la sesión no guarda el archivo", async () => {
  let finish!: (blob: Blob) => void;
  history();
  const { download, save } = prepareDownloads();
  download.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await openLoad();
  fireEvent.click(
    await screen.findByRole("button", { name: "Descargar todos los CSV" }),
  );
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  act(() => api.clear());
  await act(async () => finish(new Blob(["late"])));
  expect(save).not.toHaveBeenCalled();
});
it("al reabrir con otra fuente descarta el lote anterior y consulta sin escribir hasta la nueva descarga", async () => {
  const read = history();
  const { generate, save } = prepareDownloads();
  const summary = await openLoad();
  await userEvent.click(
    await screen.findByRole("button", { name: "Descargar todos los CSV" }),
  );
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  await userEvent.click(summary);
  const source = {
    ...syntheticBatch.source,
    id: "source-new",
    sha256: "c".repeat(64),
  };
  read.mockResolvedValue({ ...syntheticClassification, source });
  generate.mockResolvedValue({
    batch: { ...syntheticBatch, source },
    reused: false,
  });
  await userEvent.click(summary);
  const download = await screen.findByRole("button", {
    name: "Descargar todos los CSV",
  });
  expect(generate).toHaveBeenCalledOnce();
  await userEvent.click(download);
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(generate.mock.calls[1][0]).toEqual({
    load_id: syntheticLoad.id,
    source,
  });
});
