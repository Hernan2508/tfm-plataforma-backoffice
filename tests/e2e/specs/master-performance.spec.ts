import { test, expect, type APIResponse } from "@playwright/test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { fillSecret } from "../sensitive";

const file = process.env.INC001_FIXTURES;
const fixture =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
test.skip(
  !fixture?.operational_masters?.matriz_unica?.headers ||
    !process.env.INC001_BASE_URL,
  "Requiere nueva ventana y cohorte sintética representativa",
);
const LIMIT_MS = 300_000;
type Metric = {
  operation: string;
  duration_ms: number;
  status?: number;
  request_bytes?: number;
  response_bytes?: number;
  within_timeout: boolean;
  timed_out: boolean;
  failed?: boolean;
};

test("Maestras rendimiento API sintético 20000 filas 53 columnas una cohorte", async ({
  page,
}, info) => {
  test.skip(
    info.project.name !== "desktop",
    "Medición API única; no repetir por viewport móvil",
  );
  test.setTimeout(5 * LIMIT_MS + 120_000);
  const metrics: Metric[] = [];
  const result = {
    row_count: 20_000,
    column_count: 53,
    period: "2026-12",
    timeout_ms: LIMIT_MS,
    optional_column_count: 0,
    optional_cell_count: 0,
    empty_optional_cells: 0,
    empty_optional_percent: null as number | null,
    upload_csv_bytes: 0,
    preview_warning_count: null as number | null,
    operations: metrics,
  };
  async function measure(
    operation: string,
    request: () => Promise<APIResponse>,
    requestBytes?: number,
  ) {
    console.log("Operación de rendimiento en curso:", operation);
    const start = performance.now();
    try {
      const response = await request();
      const body = await response.body();
      const duration = performance.now() - start;
      metrics.push({
        operation,
        duration_ms: Math.round(duration),
        status: response.status(),
        request_bytes: requestBytes,
        response_bytes: body.length,
        within_timeout: duration <= LIMIT_MS,
        timed_out: false,
      });
      expect(duration, operation).toBeLessThanOrEqual(LIMIT_MS);
      return { response, body };
    } catch (error) {
      if (!metrics.some((metric) => metric.operation === operation))
        metrics.push({
          operation,
          duration_ms: Math.round(performance.now() - start),
          request_bytes: requestBytes,
          within_timeout: false,
          timed_out: /timeout/i.test(String(error)),
          failed: true,
        });
      throw new Error(
        `${operation}: medición incompleta o fallida; consultar métricas saneadas, sin cuerpos ni credenciales.`,
      );
    }
  }
  try {
    const master = fixture.operational_masters.matriz_unica;
    const headers: string[] = master.headers;
    expect(headers).toHaveLength(result.column_count);
    await page.goto("/login");
    await page
      .getByLabel("Correo", { exact: true })
      .fill(fixture.profiles.master_owner.email);
    await fillSecret(
      page.getByLabel("Contraseña", { exact: true }),
      fixture.profiles.master_owner.password,
    );
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Inicio", exact: true }),
    ).toBeVisible();
    const csrf = await (await page.request.get("/api/v1/auth/csrf")).json();
    const security = { "X-CSRFToken": csrf.csrf_token };
    const detail = await (
      await page.request.get(`/api/v1/masters/${master.id}`)
    ).json();
    let created: APIResponse;
    try {
      created = await page.request.post(`/api/v1/masters/${master.id}/drafts`, {
        data: { expected_revision: detail.revision, period: result.period },
        headers: security,
        timeout: LIMIT_MS,
      });
    } catch {
      throw new Error(
        "Preparación de borrador de rendimiento fallida; headers y credenciales omitidos.",
      );
    }
    expect(created.status()).toBe(201);
    const draft = await created.json();
    const path = `/api/v1/masters/${master.id}/drafts/${draft.id}`;
    const optionalNames: string[] = draft.schema.fields
      .filter(
        (field: { is_key: boolean; source_name: string }) =>
          !field.is_key && field.source_name !== "Periodo",
      )
      .map((field: { source_name: string }) => field.source_name);
    const optionalPositions = new Map(
      optionalNames.map((name, index) => [name, index]),
    );
    result.optional_column_count = optionalNames.length;
    result.optional_cell_count = result.row_count * optionalNames.length;
    expect(result.optional_column_count).toBe(47);
    const lines = [headers.join(",")];
    for (let index = 0; index < result.row_count; index++) {
      const value = `QA${String(index).padStart(5, "0")}`;
      lines.push(
        headers
          .map((header) => {
            if (header === "Periodo") return "202612";
            const optionalIndex = optionalPositions.get(header);
            if (
              optionalIndex !== undefined &&
              (index + optionalIndex) % 4 === 0
            ) {
              result.empty_optional_cells++;
              return "";
            }
            return value;
          })
          .join(","),
      );
    }
    const upload = Buffer.from(lines.join("\r\n") + "\r\n", "utf8");
    result.empty_optional_percent =
      (100 * result.empty_optional_cells) / result.optional_cell_count;
    result.upload_csv_bytes = upload.length;
    expect(result.empty_optional_percent).toBe(25);
    expect(upload.length).toBeLessThanOrEqual(16 * 1024 * 1024);
    const previewResult = await measure(
      "create_preview",
      () =>
        page.request.post(path + "/imports", {
          multipart: {
            expected_revision: String(draft.revision),
            mode: "replace",
            file: {
              name: "qa-20000x53.csv",
              mimeType: "text/csv",
              buffer: upload,
            },
          },
          headers: security,
          timeout: LIMIT_MS,
        }),
      upload.length,
    );
    expect(previewResult.response.status()).toBe(201);
    const preview = JSON.parse(previewResult.body.toString("utf8"));
    expect(preview.row_count).toBe(result.row_count);
    result.preview_warning_count = preview.warning_count;
    expect(preview.warning_count).toBeGreaterThan(0);
    expect(preview.can_confirm).toBe(true);
    const confirmBody = {
      expected_revision: preview.revision,
      expected_draft_revision: draft.revision,
      request_id: randomUUID(),
      confirm_replace: true,
    };
    const confirmed = await measure(
      "confirm_import",
      () =>
        page.request.post(`${path}/imports/${preview.id}/confirm`, {
          data: confirmBody,
          headers: security,
          timeout: LIMIT_MS,
        }),
      Buffer.byteLength(JSON.stringify(confirmBody)),
    );
    expect(confirmed.response.status()).toBe(200);
    const confirmedDraft = JSON.parse(confirmed.body.toString("utf8")).draft;
    const lookup = await measure("lookup_first_row", () =>
      page.request.get(path + "/rows?page=1&page_size=1", {
        timeout: LIMIT_MS,
      }),
    );
    expect(lookup.response.status()).toBe(200);
    const rows = JSON.parse(lookup.body.toString("utf8"));
    expect(rows.count).toBe(result.row_count);
    const field = confirmedDraft.schema.fields.find(
      (candidate: { source_name: string }) =>
        candidate.source_name === "Nota_QA",
    );
    expect(field).toBeTruthy();
    const editBody = {
      expected_revision: confirmedDraft.revision,
      values: { [field.id]: "QA celda medida" },
    };
    const edited = await measure(
      "edit_one_cell",
      () =>
        page.request.patch(`${path}/rows/${rows.results[0].id}`, {
          data: editBody,
          headers: security,
          timeout: LIMIT_MS,
        }),
      Buffer.byteLength(JSON.stringify(editBody)),
    );
    expect(edited.response.status()).toBe(200);
    expect(
      JSON.parse(edited.body.toString("utf8")).validation_summary.row_count,
    ).toBe(result.row_count);
    const exported = await measure("export_xlsx", () =>
      page.request.get(path + "/export", { timeout: LIMIT_MS }),
    );
    expect(exported.response.status()).toBe(200);
    expect(exported.response.headers()["content-type"]).toContain(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(exported.body.length).toBeGreaterThan(0);
  } finally {
    writeFileSync(
      info.outputPath("master-api-performance.json"),
      JSON.stringify(result, null, 2),
    );
    console.log("Métricas API sintéticas:", JSON.stringify(result));
  }
});
