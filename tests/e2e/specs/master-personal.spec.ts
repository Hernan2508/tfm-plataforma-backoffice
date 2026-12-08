import { test, expect, type Page, type Locator } from "@playwright/test";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { browserQA } from "../isolated-browser-context";
import { fillSecret } from "../sensitive";

function workbookSummary(bytes: Buffer) {
  return JSON.parse(
    execFileSync(
      resolve("../../backend/.venv/Scripts/python.exe"),
      [
        "-c",
        "import io,json,sys;from openpyxl import load_workbook;w=load_workbook(io.BytesIO(sys.stdin.buffer.read()),read_only=True);rows=list(w['Datos'].values);h=list(rows[0]);print(json.dumps({'count':len(rows)-1,'first':dict(zip(h,rows[1])),'last':dict(zip(h,rows[-1]))}));w.close()",
      ],
      { input: bytes, encoding: "utf8", timeout: 15_000 },
    ),
  );
}

function fixture() {
  expect(browserQA(), "Personal requires isolated synthetic QA").toBeTruthy();
  const value = JSON.parse(readFileSync(process.env.INC001_FIXTURES!, "utf8"));
  expect(value.operational_masters.personal.headers).toHaveLength(39);
  return value;
}

async function login(page: Page, data: ReturnType<typeof fixture>) {
  await page.goto("/login");
  await page
    .getByLabel("Correo", { exact: true })
    .fill(data.profiles.master_owner.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    data.profiles.master_owner.password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
}

async function contained(page: Page, node: Locator) {
  const bounds = (await node.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(
    page.viewportSize()!.width + 1,
  );
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(
    page.viewportSize()!.height + 1,
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}

async function counts(page: Page, root: string) {
  const sources = await page.request.get(root + "/sources");
  const drafts = await page.request.get(root + "/drafts");
  expect(sources.status()).toBe(200);
  expect(drafts.status()).toBe(200);
  const body = await sources.json();
  return {
    sources: body.results.reduce(
      (total: number, year: { periods: { sources: unknown[] }[] }) =>
        total +
        year.periods.reduce((sum, period) => sum + period.sources.length, 0),
      0,
    ),
    drafts: (await drafts.json()).count as number,
  };
}

test("Personal diaria registra 1598 filas sintéticas conservando duplicados y ceros", async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  const data = fixture();
  const master = data.operational_masters.personal;
  const root = `/api/v1/masters/${master.id}`;
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page, data);
  await page.goto(`/masters/${master.id}`);
  const before = await counts(page, root);
  const stamp = Date.now().toString();
  const rows = Array.from({ length: 1551 }, (_, index) => ({
    Fecha: "20260428",
    DNI: String(index + 1).padStart(8, "0"),
    APELLIDOSYNOMBRES: `Persona QA ${stamp} ${index}`,
    AREA: "QA",
    CIP: `QA-${stamp}-${index}`,
  }));
  for (let index = 0; index < 47; index++) {
    rows.push(
      index >= 32
        ? { ...rows[index] }
        : {
            ...rows[index],
            APELLIDOSYNOMBRES: `Repetición QA ${stamp} ${index}`,
            CIP: `QA-${stamp}-repeat-${index}`,
          },
    );
  }
  const csv = (records: typeof rows) =>
    Buffer.from(
      master.headers.join(",") +
        "\r\n" +
        records
          .map((row) =>
            master.headers
              .map((header: keyof typeof row) => row[header] ?? "")
              .join(","),
          )
          .join("\r\n") +
        "\r\n",
      "utf8",
    );
  await page.getByRole("button", { name: "Importar CSV", exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: "Importar CSV",
    exact: true,
  });
  const date = dialog.getByLabel("Fecha del archivo", { exact: true });
  await expect(date).toHaveAttribute("type", "date");
  await date.fill("2026-04-28");
  const template = await page.request.get(root + "/template.csv");
  expect(template.status()).toBe(200);
  expect(
    (await template.text())
      .replace(/^\uFEFF/, "")
      .trim()
      .split(","),
  ).toEqual(master.headers);
  const response = () =>
    page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === root + "/csv-sources" &&
        r.request().method() === "POST",
    );
  const invalidRows = rows.map((row) => ({ ...row }));
  invalidRows[0].Fecha = "20260429";
  await dialog.getByLabel("Archivo CSV", { exact: true }).setInputFiles({
    name: "personal-invalid-synthetic.csv",
    mimeType: "text/csv",
    buffer: csv(invalidRows),
  });
  let pending = response();
  await dialog
    .getByRole("button", { name: "Subir archivo", exact: true })
    .click();
  let received = await pending;
  expect(received.status()).toBe(200);
  const rejected = await received.json();
  expect(rejected.status).toBe("rejected");
  expect(rejected.summary.error_count).toBe(1);
  expect(await counts(page, root)).toEqual(before);
  await expect(
    dialog.getByText("La fuente no se registró", { exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await contained(page, dialog);
  await dialog
    .getByText("La fuente no se registró", { exact: true })
    .scrollIntoViewIfNeeded();
  await page.screenshot({
    path: info.outputPath("personal-invalid-date-mobile.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const upload = csv(rows);
  const name = `personal-synthetic-${stamp}.csv`;
  await dialog
    .getByLabel("Archivo CSV", { exact: true })
    .setInputFiles({ name, mimeType: "text/csv", buffer: upload });
  pending = response();
  await dialog
    .getByRole("button", { name: "Subir archivo", exact: true })
    .click();
  received = await pending;
  expect(received.status()).toBe(200);
  const reviewed = await received.json();
  await received.finished();
  const reviewMs = received.request().timing().responseEnd;
  expect(reviewMs).toBeGreaterThan(0);
  expect(reviewed.status).toBe("review_required");
  expect(reviewed.summary).toMatchObject({
    row_count: 1598,
    error_count: 0,
    warning_count: 62,
  });
  expect(reviewed.observation_summary.groups).toHaveLength(2);
  expect(reviewed.observation_summary.groups).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        code: "duplicate_dni",
        occurrence_count: 47,
        record_count: 94,
      }),
      expect.objectContaining({
        code: "duplicate_row",
        occurrence_count: 15,
        record_count: 30,
      }),
    ]),
  );
  expect(reviewed.observation_summary.affected_record_count).toBe(94);
  expect(await counts(page, root)).toEqual(before);
  const register = dialog.getByRole("button", {
    name: "Registrar fuente",
    exact: true,
  });
  await expect(register).toBeDisabled();
  await expect(
    dialog.getByText("DNI repetidos", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByText("Filas idénticas", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: info.outputPath("personal-review-desktop.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await contained(page, dialog);
  await register.scrollIntoViewIfNeeded();
  await contained(page, register);
  await page.screenshot({
    path: info.outputPath("personal-review-mobile.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await dialog
    .getByRole("checkbox", { name: /He revisado los avisos/ })
    .check();
  pending = response();
  await register.click();
  received = await pending;
  expect(received.status()).toBe(201);
  const registered = await received.json();
  expect(registered.status).toBe("registered");
  expect(registered.source.row_count).toBe(1598);
  expect(registered.source.period).toBe("2026-04-28");
  expect(registered.source.registered_by).not.toBeNull();
  expect(registered.source.registered_at).toBeTruthy();
  expect(registered).not.toHaveProperty("draft");
  expect(registered).not.toHaveProperty("import");
  await received.finished();
  await expect(dialog).toHaveCount(0);
  expect(await counts(page, root)).toEqual({
    ...before,
    sources: before.sources + 1,
  });
  const source = `${root}/sources/${registered.source.id}`;
  const firstResponse = await page.request.get(source + "/rows?page_size=50");
  const lastResponse = await page.request.get(
    source + "/rows?page=32&page_size=50",
  );
  expect(firstResponse.status()).toBe(200);
  expect(lastResponse.status()).toBe(200);
  const first = await firstResponse.json();
  const last = await lastResponse.json();
  expect(first.count).toBe(1598);
  expect(last.count).toBe(1598);
  const fields = Object.fromEntries(
    first.schema.fields.map((f: { source_name: string; id: string }) => [
      f.source_name,
      f.id,
    ]),
  );
  expect(first.results[0].values[fields.DNI]).toBe("00000001");
  expect(first.results[0].values[fields.CIP]).toBe(rows[0].CIP);
  expect(last.results.at(-1).values[fields.CIP]).toBe(rows.at(-1)!.CIP);
  const exported = await page.request.get(source + "/export");
  expect(exported.status()).toBe(200);
  const exportedWorkbook = workbookSummary(await exported.body());
  expect(exportedWorkbook.first.DNI).toBe("00000001");
  expect(exportedWorkbook.count).toBe(1598);
  expect(exportedWorkbook.last.CIP).toBe(rows.at(-1)!.CIP);
  const sourceRow = page
    .getByRole("row")
    .filter({ has: page.getByText(name, { exact: true }) });
  await expect(sourceRow).toContainText("Fuente registrada");
  await expect(sourceRow).not.toContainText("No registrado");
  await sourceRow.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: info.outputPath("personal-source-registered.png"),
    animations: "disabled",
  });
  await sourceRow.getByRole("link", { name: /Ver/ }).click();
  await expect(page).toHaveURL(
    new RegExp(`/sources/${registered.source.id}/view$`),
  );
  const grid = page.getByRole("grid", { name: "Datos de la maestra" });
  await expect(grid.getByText("00000001", { exact: true })).toBeVisible();
  await page.screenshot({
    path: info.outputPath("personal-source-read.png"),
    animations: "disabled",
  });
  await info.attach("personal-registration-measurement", {
    contentType: "application/json",
    body: JSON.stringify({
      row_count: 1598,
      column_count: 39,
      upload_bytes: upload.length,
      review_ms: reviewMs,
      registration_ms: received.request().timing().responseEnd,
      registration_status: received.status(),
      source_count_delta: 1,
      draft_count_delta: 0,
      dni_duplicate_occurrences: 47,
      row_duplicate_occurrences: 15,
      leading_zero_preserved: true,
    }),
  });
});

test("Personal manual protege Fecha y las matrices existentes conservan meses", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  const data = fixture();
  const master = data.operational_masters.personal;
  const root = `/api/v1/masters/${master.id}`;
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page, data);
  for (const kind of ["matriz_unica", "backs_agrupados"]) {
    const monthly = data.operational_masters[kind];
    await page.goto(`/masters/${monthly.id}`);
    const detail = await page.request.get(`/api/v1/masters/${monthly.id}`);
    expect(detail.status()).toBe(200);
    expect((await detail.json()).period_granularity).toBe("month");
    await page
      .getByRole("button", { name: "Importar CSV", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Importar CSV",
      exact: true,
    });
    await expect(
      dialog.getByLabel("Periodo del archivo", { exact: true }),
    ).toHaveAttribute("type", "month");
    await dialog
      .locator(".modal-footer")
      .getByRole("button", { name: "Cancelar", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
  }
  await page.goto(`/masters/${master.id}`);
  const before = await counts(page, root);
  await page
    .getByRole("button", { name: "Crear manualmente", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Crear manualmente",
    exact: true,
  });
  const date = dialog.getByLabel("Fecha del borrador", { exact: true });
  await expect(date).toHaveAttribute("type", "date");
  await date.fill("2026-04-29");
  const checkbox = dialog.getByRole("checkbox");
  if (await checkbox.count()) await checkbox.check();
  const created = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === root + "/drafts" &&
      r.request().method() === "POST",
  );
  await dialog
    .getByRole("button", { name: "Crear borrador vacío", exact: true })
    .click();
  const createdResponse = await created;
  expect(createdResponse.status()).toBe(201);
  const draft = await createdResponse.json();
  await expect(page).toHaveURL(new RegExp(`/drafts/${draft.id}$`));
  await page.getByRole("button", { name: "Agregar fila", exact: true }).click();
  const area = page.getByRole("textbox", {
    name: "Valor de AREA",
    exact: true,
  });
  await area.fill("QA manual");
  await area.press("Enter");
  const dateCell = page.getByRole("button", { name: /^Fecha, fila 1:/ });
  await expect(dateCell).toContainText("20260429");
  await dateCell.click();
  await dateCell.press("F2");
  await expect(
    page.getByRole("textbox", { name: "Valor de Fecha", exact: true }),
  ).toHaveCount(0);
  const saved = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === `${root}/drafts/${draft.id}/rows/batch` &&
      r.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "Guardar cambios", exact: true })
    .click();
  expect((await saved).status()).toBe(200);
  const rowsResponse = await page.request.get(
    `${root}/drafts/${draft.id}/rows`,
  );
  expect(rowsResponse.status()).toBe(200);
  const rows = await rowsResponse.json();
  expect(rows.count).toBe(1);
  const detailResponse = await page.request.get(`${root}/drafts/${draft.id}`);
  expect(detailResponse.status()).toBe(200);
  const detail = await detailResponse.json();
  const temporal = detail.schema.fields.find(
    (field: { source_name: string }) => field.source_name === "Fecha",
  );
  expect(temporal.is_period).toBe(true);
  expect(rows.results[0].values[temporal.id]).toBe("20260429");
  expect(Object.values(rows.results[0].values)).toContain("QA manual");
  expect(await counts(page, root)).toEqual({
    ...before,
    drafts: before.drafts + 1,
  });
  await page.screenshot({
    path: info.outputPath("personal-manual-editor.png"),
    animations: "disabled",
  });
  const exported = await page.request.get(`${root}/drafts/${draft.id}/export`);
  expect(exported.status()).toBe(200);
  expect(workbookSummary(await exported.body())).toMatchObject({
    count: 1,
    first: { Fecha: "20260429", AREA: "QA manual" },
  });
});
