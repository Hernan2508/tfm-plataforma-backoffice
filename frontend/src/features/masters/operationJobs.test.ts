// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { components } from "../../contract";
import { api, ApiError } from "../../shared/api/accessClient";
import {
  operationJobsApi,
  runMasterJob,
  exportMasterJob,
  completeMasterJob,
} from "./operationJobs";
import { mastersApi } from "./api";
import { syntheticImport } from "./testFixtures";
type Job = components["schemas"]["OperationJob"];
const input = {
  kind: "import" as const,
  draft_id: "draft",
  expected_revision: 7,
  source_id: "source",
};
const job = (status: Job["status"], extra: Partial<Job> = {}): Job => ({
  id: "job",
  kind: "import",
  status,
  progress: { completed: 0, total: null, phase: "queued" },
  created_at: "",
  updated_at: "",
  cancel_requested: false,
  result:
    status === "succeeded" ? { draft_id: "draft", import_id: "import" } : null,
  error: null,
  ...extra,
});
beforeEach(() => {
  vi.useFakeTimers();
  api.clear();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
});
afterEach(() => {
  api.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
it("no resuelve al encolar, expone progreso real y espera al resultado terminal", async () => {
  vi.spyOn(operationJobsApi, "create").mockResolvedValue({
    job: job("queued"),
  });
  vi.spyOn(operationJobsApi, "get").mockResolvedValue({
    job: job("succeeded", {
      progress: { phase: "done", completed: 8, total: 8 },
    }),
  });
  const progress = vi.fn();
  let settled = false;
  const pending = runMasterJob("master", input, progress).then((result) => {
    settled = true;
    return result;
  });
  await vi.advanceTimersByTimeAsync(1999);
  expect(settled).toBe(false);
  expect(operationJobsApi.get).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  const result = await pending;
  expect(result.status).toBe("succeeded");
  expect(progress).toHaveBeenLastCalledWith({
    phase: "processing",
    loaded: 8,
    total: 8,
  });
  completeMasterJob(result);
});
it("un POST incierto conserva request_id y una consulta fallida retoma el mismo job", async () => {
  const create = vi
    .spyOn(operationJobsApi, "create")
    .mockRejectedValueOnce(new ApiError(503, "service_unavailable"))
    .mockResolvedValue({ job: job("running") });
  await expect(runMasterJob("master", input)).rejects.toMatchObject({
    status: 503,
  });
  const get = vi
    .spyOn(operationJobsApi, "get")
    .mockRejectedValueOnce(new ApiError(503, "service_unavailable"))
    .mockResolvedValue({ job: job("succeeded") });
  const waiting = runMasterJob("master", input).catch((error) => error);
  await vi.advanceTimersByTimeAsync(2000);
  expect(await waiting).toMatchObject({ status: 503 });
  expect(create.mock.calls[0][1]).toEqual(create.mock.calls[1][1]);
  expect(create.mock.calls[0][1]).toMatchObject({
    request_id: expect.stringMatching(/^[a-f0-9-]{36}$/),
  });
  const result = await runMasterJob("master", input);
  expect(create).toHaveBeenCalledTimes(2);
  expect(get).toHaveBeenCalledTimes(2);
  completeMasterJob(result);
});
it("aborta la espera al salir, se pausa oculta y no reutiliza resultados entre sesiones", async () => {
  const create = vi
    .spyOn(operationJobsApi, "create")
    .mockResolvedValue({ job: job("running") });
  const get = vi.spyOn(operationJobsApi, "get");
  const controller = new AbortController();
  const pending = runMasterJob(
    "master",
    input,
    undefined,
    controller.signal,
  ).catch((error) => error);
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  await pending;
  await vi.advanceTimersByTimeAsync(4000);
  expect(get).not.toHaveBeenCalled();
  api.clear();
  const visible = vi.mocked(
    Object.getOwnPropertyDescriptor(document, "visibilityState")!.get!,
  );
  visible.mockReturnValue("hidden");
  const next = runMasterJob("master", input).catch((error) => error);
  await vi.advanceTimersByTimeAsync(4000);
  expect(create).toHaveBeenCalledTimes(1);
  visible.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(0);
  expect(create).toHaveBeenCalledTimes(2);
  expect(create.mock.calls[0][1]).not.toEqual(create.mock.calls[1][1]);
  api.clear();
  await next;
});
it("mapea errores estáticos y no refleja el mensaje del servidor", async () => {
  vi.spyOn(operationJobsApi, "create").mockResolvedValue({
    job: job("failed", {
      error: { code: "conflict", message: "VALOR PRIVADO" },
    }),
  });
  await expect(runMasterJob("master", input)).rejects.toMatchObject({
    status: 409,
  });
  try {
    await runMasterJob("master", input);
  } catch (error) {
    expect((error as Error).message).not.toContain("PRIVADO");
  }
});
it("recupera el DTO de importación por referencias y no confirma ni publica", async () => {
  vi.spyOn(operationJobsApi, "create").mockResolvedValue({
    job: job("succeeded"),
  });
  const read = vi
    .spyOn(mastersApi, "import")
    .mockResolvedValue(syntheticImport);
  const confirm = vi.spyOn(mastersApi, "confirmImport");
  const publish = vi.spyOn(mastersApi, "publish");
  expect(
    await mastersApi.createImport("master", "draft", {
      expected_revision: 7,
      source_id: "source",
      mode: "replace",
    }),
  ).toBe(syntheticImport);
  expect(read).toHaveBeenCalledWith("master", "draft", "import", undefined);
  expect(confirm).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});
it("descarga sólo el endpoint privado del job y rechaza URLs externas", async () => {
  const create = vi.spyOn(operationJobsApi, "create").mockResolvedValue({
    job: job("succeeded", {
      kind: "export",
      result: {
        download_url: "/api/v1/jobs/job/download",
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      },
    }),
  });
  const blob = new Blob(["synthetic"]);
  const download = vi.spyOn(api, "download").mockResolvedValue(blob);
  expect(
    await exportMasterJob("master", { kind: "source", source_id: "source" }),
  ).toBe(blob);
  expect(download).toHaveBeenCalledWith(
    "/jobs/job/download",
    expect.any(AbortSignal),
    undefined,
  );
  create.mockResolvedValue({
    job: job("succeeded", {
      kind: "export",
      result: {
        download_url: "https://external.invalid/private",
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      },
    }),
  });
  await expect(
    exportMasterJob("master", { kind: "version", version_id: "version" }),
  ).rejects.toMatchObject({ status: 400 });
  expect(download).toHaveBeenCalledTimes(1);
});
it("mantiene bytes y filename de multipart sin enviar el mode legado al job", async () => {
  const create = vi
    .spyOn(operationJobsApi, "create")
    .mockResolvedValue({ job: job("succeeded") });
  vi.spyOn(mastersApi, "import").mockResolvedValue(syntheticImport);
  const file = new File(["code\n001"], "synthetic.csv", { type: "text/csv" });
  const body = new FormData();
  body.set("file", file);
  body.set("mode", "replace");
  body.set("expected_revision", "7");
  await mastersApi.createImport("master", "draft", body);
  const sent = create.mock.calls[0][1] as FormData;
  expect(Array.from(sent.keys()).sort()).toEqual([
    "draft_id",
    "expected_revision",
    "file",
    "kind",
    "request_id",
  ]);
  expect((sent.get("file") as File).name).toBe(file.name);
  expect((sent.get("file") as File).size).toBe(file.size);
});
it("reintentar el mismo archivo tras un POST incierto conserva request_id aunque se reconstruya FormData", async () => {
  const create = vi
    .spyOn(operationJobsApi, "create")
    .mockRejectedValueOnce(new ApiError(503, "service_unavailable"))
    .mockResolvedValueOnce({ job: job("succeeded") });
  vi.spyOn(mastersApi, "import").mockResolvedValue(syntheticImport);
  const file = new File(["code\n001"], "synthetic.csv");
  const body = () => {
    const value = new FormData();
    value.set("file", file);
    value.set("mode", "replace");
    value.set("expected_revision", "7");
    return value;
  };
  await expect(
    mastersApi.createImport("master", "draft", body()),
  ).rejects.toMatchObject({ status: 503 });
  await mastersApi.createImport("master", "draft", body());
  expect((create.mock.calls[0][1] as FormData).get("request_id")).toBe(
    (create.mock.calls[1][1] as FormData).get("request_id"),
  );
});
it("un fallo al recuperar el DTO retoma el resultado confirmado sin volver a crear la importación", async () => {
  const create = vi
    .spyOn(operationJobsApi, "create")
    .mockResolvedValue({ job: job("succeeded") });
  const get = vi
    .spyOn(operationJobsApi, "get")
    .mockResolvedValue({ job: job("succeeded") });
  vi.spyOn(mastersApi, "import")
    .mockRejectedValueOnce(new ApiError(503, "service_unavailable"))
    .mockResolvedValueOnce(syntheticImport);
  const body = {
    expected_revision: 7,
    source_id: "source",
    mode: "replace" as const,
  };
  await expect(
    mastersApi.createImport("master", "draft", body),
  ).rejects.toMatchObject({ status: 503 });
  expect(await mastersApi.createImport("master", "draft", body)).toBe(
    syntheticImport,
  );
  expect(create).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledTimes(1);
});
it("validación de import conserva ambas revisiones y recupera la previsualización sin confirmar", async () => {
  const create = vi
    .spyOn(operationJobsApi, "create")
    .mockResolvedValue({ job: job("succeeded", { kind: "validate" }) });
  vi.spyOn(mastersApi, "import").mockResolvedValue(syntheticImport);
  expect(
    await mastersApi.validateImport("master", "draft", "import", {
      expected_revision: 7,
      expected_draft_revision: 3,
    }),
  ).toBe(syntheticImport);
  expect(create.mock.calls[0][1]).toMatchObject({
    kind: "validate",
    draft_id: "draft",
    import_id: "import",
    expected_revision: 7,
    expected_draft_revision: 3,
    request_id: expect.any(String),
  });
});
it("un artefacto caducado permite otro intento explícito sin descargar el viejo", async () => {
  const create = vi
    .spyOn(operationJobsApi, "create")
    .mockResolvedValueOnce({
      job: job("succeeded", {
        kind: "export",
        result: {
          download_url: "/api/v1/jobs/job/download",
          expires_at: new Date(Date.now() - 1).toISOString(),
        },
      }),
    })
    .mockResolvedValueOnce({
      job: job("succeeded", {
        kind: "export",
        result: {
          download_url: "/api/v1/jobs/job/download",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        },
      }),
    });
  const download = vi.spyOn(api, "download").mockResolvedValue(new Blob());
  const context = { kind: "source" as const, source_id: "source" };
  await expect(exportMasterJob("master", context)).rejects.toMatchObject({
    status: 409,
  });
  expect(download).not.toHaveBeenCalled();
  await exportMasterJob("master", context);
  expect(download).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0][1]).not.toEqual(create.mock.calls[1][1]);
});
