import { test, expect, type Page, type Locator } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { browserQA } from "../isolated-browser-context";
import { fillSecret } from "../sensitive";

function sourceCount(body: {
  results: { periods: { sources: unknown[] }[] }[];
}) {
  return body.results.reduce(
    (total, year) =>
      total +
      year.periods.reduce((count, period) => count + period.sources.length, 0),
    0,
  );
}

async function contained(page: Page, node: Locator) {
  const box = (await node.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(
    page.viewportSize()!.height + 1,
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}

test("CSV recupera el registro real cuya respuesta se perdió sin duplicar fuente", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  expect(browserQA(), "Recovery requires isolated synthetic QA").toBeTruthy();
  const fixture = JSON.parse(
    readFileSync(process.env.INC001_FIXTURES!, "utf8"),
  );
  const actor = fixture.profiles.master_owner;
  const master = fixture.operational_masters.matriz_unica;
  const root = `/api/v1/masters/${master.id}`;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/login");
  await page.getByLabel("Correo", { exact: true }).fill(actor.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    actor.password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
  await page.goto(`/masters/${master.id}`);
  const counts = async () => {
    const drafts = await page.request.get(root + "/drafts");
    const versions = await page.request.get(root + "/versions");
    const sources = await page.request.get(root + "/sources");
    for (const response of [drafts, versions, sources])
      expect(response.ok()).toBe(true);
    return {
      drafts: (await drafts.json()).count,
      versions: (await versions.json()).count,
      sources: sourceCount(await sources.json()),
    };
  };
  const before = await counts();
  await page.getByRole("button", { name: "Importar CSV", exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: "Importar CSV",
    exact: true,
  });
  await dialog
    .getByLabel("Periodo del archivo", { exact: true })
    .fill("2026-10");
  const lines = Buffer.from(master.csv, "base64")
    .toString("utf8")
    .trim()
    .split(/\r?\n/);
  const cells = lines[2].split(",").map((cell: string) => cell || "QA-VALUE");
  cells[0] = `QA-LOST-SOURCE-RESPONSE-${Date.now()}`;
  await dialog.getByLabel("Archivo CSV", { exact: true }).setInputFiles({
    name: "synthetic-source-recovery.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(lines[0] + "\r\n" + cells.join(",") + "\r\n"),
  });
  const writes: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      request.method() === "POST" &&
      path.startsWith(root) &&
      !path.endsWith("/rows/query")
    )
      writes.push(path);
  });
  let committed:
    | {
        source: { id: string; row_count: number; sha256: string };
        master_revision: number;
      }
    | undefined;
  await page.route(
    new RegExp(root + "/csv-sources$"),
    async (route) => {
      const response = await route.fetch({ maxRetries: 0 });
      expect(response.status()).toBe(201);
      committed = await response.json();
      expect(committed!.source.row_count).toBe(1);
      await route.abort("connectionreset");
    },
    { times: 1 },
  );
  await dialog
    .getByRole("button", { name: "Subir archivo", exact: true })
    .click();
  const retry = dialog.getByRole("button", {
    name: "Reintentar registro",
    exact: true,
  });
  await expect(retry).toBeVisible();
  await expect(
    dialog.getByText("Registro pendiente de confirmar", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByLabel("Archivo CSV", { exact: true }),
  ).toBeDisabled();
  expect(writes).toEqual([root + "/csv-sources"]);
  await contained(page, dialog);
  await page.screenshot({
    path: info.outputPath("csv-source-response-lost.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await contained(page, dialog);
  await contained(page, retry);
  await page.screenshot({
    path: info.outputPath("csv-source-response-lost-mobile.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const replayed = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === root + "/csv-sources" &&
      r.request().method() === "POST",
  );
  await retry.click();
  const replay = await replayed;
  expect(replay.status()).toBe(201);
  const repeated = await replay.json();
  expect(repeated.source.id).toBe(committed!.source.id);
  expect(repeated.master_revision).toBe(committed!.master_revision);
  // The server's HMAC receipt rejects changed payloads; only an identical replay
  // can return this same source and revision with 201 after the response was lost.
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByText(/Fuente registrada\. synthetic-source-recovery\.csv/),
  ).toBeVisible();
  expect(await counts()).toEqual({ ...before, sources: before.sources + 1 });
  expect(writes).toEqual([root + "/csv-sources", root + "/csv-sources"]);
  const rows = await page.request.get(
    `${root}/sources/${committed!.source.id}/rows`,
  );
  expect(rows.status()).toBe(200);
  expect((await rows.json()).count).toBe(1);
  await page.screenshot({
    path: info.outputPath("csv-source-recovered.png"),
    animations: "disabled",
  });
  await info.attach("csv-source-registration-recovery", {
    body: JSON.stringify({
      initial_status: 201,
      retry_status: replay.status(),
      response_lost_after_commit: true,
      registration_requests: 2,
      source_count_delta: 1,
      draft_count_delta: 0,
      same_source: true,
      row_count: 1,
    }),
    contentType: "application/json",
  });
});

for (const kind of ["matriz_unica", "backs_agrupados"] as const) {
  test(`Entrada manual y CSV, plantilla sin borrador y ayuda accesible: ${kind}`, async ({
    page,
  }, info) => {
    test.setTimeout(180_000);
    expect(
      browserQA(),
      "Only isolated synthetic QA may create drafts",
    ).toBeTruthy();
    const fixture = JSON.parse(
      readFileSync(process.env.INC001_FIXTURES!, "utf8"),
    );
    const actor = fixture.profiles.master_owner;
    const master = fixture.operational_masters[kind];
    const root = `/api/v1/masters/${master.id}`;
    const desktop = kind === "matriz_unica";
    await page.setViewportSize(
      desktop ? { width: 1440, height: 900 } : { width: 390, height: 844 },
    );
    await page.goto("/login");
    await page.getByLabel("Correo", { exact: true }).fill(actor.email);
    await fillSecret(
      page.getByLabel("Contraseña", { exact: true }),
      actor.password,
    );
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Inicio", exact: true }),
    ).toBeVisible();
    if (!desktop)
      await page
        .getByRole("button", { name: "Activar tema oscuro", exact: true })
        .click();
    await page.goto(`/masters/${master.id}`);
    await expect(
      page.getByRole("button", { name: "Crear manualmente", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".master-version-legends")).toHaveCount(0);
    for (const kind of ["estados", "acciones"]) {
      const trigger = page
        .getByRole("columnheader")
        .getByRole("button", { name: `Ayuda de ${kind}`, exact: true })
        .first();
      await trigger.scrollIntoViewIfNeeded();
      await trigger.click();
      const help = page.getByRole("dialog", {
        name: `Ayuda de ${kind}`,
        exact: true,
      });
      await expect(help).toBeVisible();
      await contained(page, help);
      await page.screenshot({
        path: info.outputPath(`${kind}.png`),
        animations: "disabled",
      });
      await trigger.press("Escape");
      await expect(help).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
    const year = page
      .locator(".master-year-group")
      .filter({ has: page.locator("summary").filter({ hasText: "2025" }) });
    if (!desktop) {
      await expect(year).toHaveCount(1);
      const summary = year.locator("summary");
      await summary.click();
      await expect(year).toHaveAttribute("open", "");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await summary.click();
      await expect(year).not.toHaveAttribute("open", "");
      await summary.click();
      await expect(year.locator("table")).toBeVisible();
      await page.emulateMedia({ reducedMotion: "no-preference" });
      const currentYear = page
        .locator(".master-year-group")
        .filter({ has: page.locator("summary").filter({ hasText: "2026" }) });
      if ((await currentYear.getAttribute("open")) !== null)
        await currentYear.locator("summary").click();
      await currentYear.locator("summary").scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath("year-groups.png"),
        animations: "disabled",
      });
    }
    await page
      .getByRole("button", { name: "Crear manualmente", exact: true })
      .click();
    let dialog = page.getByRole("dialog", {
      name: "Crear manualmente",
      exact: true,
    });
    await dialog
      .getByLabel("Periodo del borrador", { exact: true })
      .fill("2026-10");
    const consent = dialog.getByRole("checkbox");
    if (await consent.count()) await consent.check();
    await contained(page, dialog);
    await page.screenshot({
      path: info.outputPath("manual.png"),
      animations: "disabled",
    });
    const created = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === `${root}/drafts` &&
        r.request().method() === "POST",
    );
    await dialog
      .getByRole("button", { name: "Crear borrador vacío", exact: true })
      .click();
    const response = await created;
    expect(response.status()).toBe(201);
    const draft = await response.json();
    await expect(page).toHaveURL(
      new RegExp(`/masters/${master.id}/drafts/${draft.id}$`),
    );
    expect(
      (await (await page.request.get(`${root}/drafts/${draft.id}/rows`)).json())
        .count,
    ).toBe(0);
    await page.goto(`/masters/${master.id}`);
    await page
      .getByRole("button", { name: "Importar CSV", exact: true })
      .click();
    dialog = page.getByRole("dialog", { name: "Importar CSV", exact: true });
    await expect(dialog.getByRole("radio")).toHaveCount(0);
    await expect(
      dialog.getByRole("button", { name: "Subir archivo", exact: true }),
    ).toBeVisible();
    await dialog
      .getByLabel("Periodo del archivo", { exact: true })
      .fill("2026-10");
    const writes: string[] = [];
    let jobReads = 0;
    page.on("request", (r) => {
      const path = new URL(r.url()).pathname;
      if (r.method() === "POST" && path.startsWith(root)) writes.push(path);
      if (r.method() === "GET" && /^\/api\/v1\/jobs\/[^/]+$/.test(path))
        jobReads++;
    });
    const timings: { operation: string; elapsedMs: number; jobGets: number }[] =
      [];
    const measure = (operation: string) => {
      const start = performance.now();
      const reads = jobReads;
      return () =>
        timings.push({
          operation,
          elapsedMs: Math.round(performance.now() - start),
          jobGets: jobReads - reads,
        });
    };
    const download = page.waitForEvent("download");
    await dialog
      .getByRole("button", { name: "Descargar plantilla CSV", exact: true })
      .click();
    const downloaded = await download;
    expect(downloaded.suggestedFilename()).toMatch(/\.csv$/i);
    const template = readFileSync((await downloaded.path())!, "utf8")
      .replace(/^\uFEFF/, "")
      .trim();
    expect(template.split(/\r?\n/)).toHaveLength(1);
    expect(template).toBe(master.headers.join(","));
    expect(writes).toHaveLength(0);
    const input = dialog.getByLabel("Archivo CSV", { exact: true });
    const submit = dialog.locator('button[type="submit"]');
    const pickCsv = (name: string, contents: string) =>
      input.setInputFiles({
        name,
        mimeType: "text/csv",
        buffer: Buffer.from(contents),
      });
    await input.setInputFiles({
      name: "wrong.xlsx",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("not a workbook"),
    });
    await expect(submit).toBeDisabled();
    await expect(
      dialog.getByText("Selecciona un CSV no vacío de hasta 16 MiB.", {
        exact: true,
      }),
    ).toBeVisible();
    expect(writes).toHaveLength(0);
    await contained(page, dialog);
    await page.screenshot({
      path: info.outputPath("csv-error.png"),
      animations: "disabled",
    });

    const lines = Buffer.from(master.csv, "base64")
      .toString("utf8")
      .trim()
      .split(/\r?\n/);
    const cells = lines[2].split(",").map((cell) => cell || "QA-VALUE");
    const validCsv = lines[0] + "\r\n" + cells.join(",") + "\r\n";
    const validKey = cells[0];
    const prepareResponse = () =>
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `${root}/csv-sources` &&
          response.request().method() === "POST",
      );
    const workCounts = async () => {
      const drafts = await page.request.get(root + "/drafts");
      const versions = await page.request.get(root + "/versions");
      const sources = await page.request.get(root + "/sources");
      expect(drafts.ok()).toBe(true);
      expect(versions.ok()).toBe(true);
      expect(sources.ok()).toBe(true);
      return {
        drafts: (await drafts.json()).count,
        versions: (await versions.json()).count,
        sources: sourceCount(await sources.json()),
      };
    };
    const beforeInvalid = await workCounts();
    expect(validCsv).toContain(",202610,");
    const duplicateCsv =
      lines[0] +
      "\r\n" +
      Array.from({ length: 150 }, (_, index) => {
        const duplicate = [...cells];
        duplicate[0] = `QA-GROUP-${Math.floor(index / 6)}`;
        if (desktop && index % 6 === 0) duplicate[0] = ` ${duplicate[0]} `;
        return duplicate.join(",");
      }).join("\r\n") +
      "\r\n";
    const missingKeys = [...cells];
    for (const name of ["Quiebre", "Motivo"]) {
      const index = master.headers.indexOf(name);
      if (index >= 0) missingKeys[index] = "";
    }
    const policyInvalid: [string, string, number][] = desktop
      ? [
          [
            "required-key-blank.csv",
            lines[0] + "\r\n" + missingKeys.join(",") + "\r\n",
            200,
          ],
        ]
      : [];
    for (const [name, content, status] of [
      ["invalid-headers.csv", "Unexpected,Header\r\nQA,only\r\n", 400],
      ["header-only.csv", lines[0] + "\r\n", 400],
      ["duplicate-key.csv", duplicateCsv, 200],
      ["invalid-period.csv", validCsv.replace(",202610,", ",202611,"), 200],
      ...policyInvalid,
    ] as const) {
      await pickCsv(name, content);
      const response = prepareResponse();
      const completed = measure(name);
      await submit.click();
      const result = await response;
      expect(result.status()).toBe(status);
      const body = await result.json();
      if (status === 200) {
        expect(body.status).toBe("rejected");
        expect(body).not.toHaveProperty("draft");
        await expect(
          dialog.getByRole("heading", { name: "La fuente no se registró" }),
        ).toBeVisible();
        const observations = dialog.getByLabel("Observaciones del archivo");
        await expect(observations.getByRole("listitem")).toHaveCount(
          body.observation_summary.groups.length,
        );
        const card = observations.getByRole("listitem").first();
        await card.locator("summary").click();
        await expect(
          card.getByText("Ejemplos de filas", { exact: true }),
        ).toBeVisible();
        await expect(
          card.getByText("Columnas de ejemplo", { exact: true }),
        ).toBeVisible();
        if (name === "duplicate-key.csv") {
          expect(body.observation_summary).toMatchObject({
            error_type_count: 1,
            error_record_count: 150,
            warning_record_count: 0,
            affected_record_count: 150,
          });
          expect(body.observation_summary.groups).toHaveLength(1);
          expect(body.observation_summary.groups[0]).toMatchObject({
            code: "duplicate_key",
            record_count: 150,
            occurrence_count: 125,
          });
          expect(body.observation_summary.groups[0].row_numbers).toHaveLength(
            10,
          );
          await expect(card.locator("summary")).toContainText(
            "Claves duplicadas",
          );
          await expect(card.locator("summary")).toContainText("150 registros");
          await expect(
            card
              .locator("dl > div")
              .filter({ hasText: "Repeticiones adicionales" })
              .locator("dd"),
          ).toHaveText("125");
          if (desktop) {
            expect(body.observation_summary.key_whitespace).toMatchObject({
              record_count: 25,
              cell_count: 25,
              fields: ["Quiebre"],
            });
            expect(
              body.observation_summary.key_whitespace.row_numbers,
            ).toHaveLength(10);
            const information = dialog.getByRole("complementary", {
              name: "Espacios en campos clave",
            });
            await expect(information).toContainText("25 registros");
            await expect(information).toContainText("25 celdas");
            await information.scrollIntoViewIfNeeded();
          }
          await contained(page, dialog);
          await page.screenshot({
            path: info.outputPath("csv-grouped-error.png"),
            animations: "disabled",
          });
          if (desktop) {
            await page.setViewportSize({ width: 390, height: 844 });
            const information = dialog.getByRole("complementary", {
              name: "Espacios en campos clave",
            });
            await information.scrollIntoViewIfNeeded();
            await expect(information).toContainText("Quiebre");
            await expect(information).toContainText("Filas de ejemplo");
            await contained(page, dialog);
            await contained(page, information);
            await contained(
              page,
              dialog
                .locator(".modal-footer")
                .getByRole("button", { name: /^(Cerrar|Cancelar)$/ }),
            );
            await page.screenshot({
              path: info.outputPath("csv-key-whitespace-mobile.png"),
              animations: "disabled",
            });
            await page.setViewportSize({ width: 1440, height: 900 });
          } else {
            expect(body.observation_summary.key_whitespace ?? null).toBeNull();
          }
        }
        if (name === "required-key-blank.csv") {
          expect(body.observation_summary.groups).toHaveLength(1);
          expect(body.observation_summary.groups[0]).toMatchObject({
            code: "required_key_blank",
            severity: "error",
            record_count: 1,
            occurrence_count: 2,
          });
          expect(body.observation_summary.warning_record_count).toBe(0);
          await expect(card.locator("summary")).toContainText(
            "Campos clave sin completar",
          );
          await page.screenshot({
            path: info.outputPath("csv-required-key.png"),
            animations: "disabled",
          });
          await page.setViewportSize({ width: 390, height: 844 });
          await contained(page, dialog);
          const cancel = dialog.locator(".modal-footer").getByRole("button", {
            name: /^(Cerrar|Cancelar)$/,
          });
          await expect(cancel).toBeVisible();
          await contained(page, cancel);
          await page.screenshot({
            path: info.outputPath("csv-required-key-mobile-guide.png"),
            animations: "disabled",
          });
          await card.locator("summary").scrollIntoViewIfNeeded();
          await contained(page, dialog);
          await contained(page, cancel);
          await page.screenshot({
            path: info.outputPath("csv-required-key-mobile.png"),
            animations: "disabled",
          });
          await page.setViewportSize({ width: 1440, height: 900 });
        }
      } else {
        expect(body.code).toBe("validation_error");
        await expect(
          dialog.getByRole("alert").filter({ hasText: body.message }),
        ).toBeVisible();
      }
      completed();
      await expect(dialog.getByRole("table")).toHaveCount(0);
      expect(await workCounts()).toEqual(beforeInvalid);
      await expect(
        dialog.getByRole("button", { name: "Registrar fuente" }),
      ).toHaveCount(0);
    }
    const atMaster = () =>
      new URL(page.url()).pathname === "/masters/" + master.id;
    expect(atMaster()).toBe(true);
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("link", { name: "Abrir el borrador creado" }),
    ).toHaveCount(0);
    expect(writes.filter((path) => path === root + "/drafts")).toHaveLength(0);
    expect(writes.some((path) => /confirm|publish/.test(path))).toBe(false);
    await contained(page, dialog);
    await page.screenshot({
      path: info.outputPath("csv-server-error.png"),
      animations: "disabled",
    });

    const reviewCells = [...cells];
    const paddedIndex = desktop ? master.headers.indexOf("Motivo") : -1;
    if (desktop) {
      expect(paddedIndex).toBeGreaterThanOrEqual(0);
      reviewCells[paddedIndex] = ` ${reviewCells[paddedIndex]} `;
    }
    {
      const keys = new Set([
        "Quiebre",
        "Motivo",
        "SubMotivo",
        "SubNivel",
        "Estado_Tematico",
        "Back_Office_BA",
        "Periodo",
      ]);
      const extra = master.headers
        .flatMap((name: string, index: number) =>
          keys.has(name) ? [] : [index],
        )
        .slice(0, 2);
      expect(extra).toHaveLength(desktop ? 2 : 1);
      for (const index of extra) reviewCells[index] = "";
    }
    const importedCount = desktop ? 16_001 : 1;
    if (desktop) expect(master.headers).toHaveLength(53);
    const optionalPositions: number[] = desktop
      ? master.headers.flatMap((name: string, index: number) =>
          [
            "Quiebre",
            "Motivo",
            "SubMotivo",
            "SubNivel",
            "Estado_Tematico",
            "Periodo",
          ].includes(name) || !reviewCells[index]
            ? []
            : [index],
        )
      : [];
    for (const index of optionalPositions) reviewCells[index] = "QA";
    const encodeUpload = () =>
      lines[0] +
      "\r\n" +
      Array.from({ length: importedCount }, (_, index) => {
        const row = [...reviewCells];
        if (index > 0) {
          row[0] = `${validKey}-${index}`;
          row[paddedIndex] = row[paddedIndex].trim();
        }
        return row.join(",");
      }).join("\r\n") +
      "\r\n";
    let uploadCsv = encodeUpload();
    if (desktop) {
      const additionalPerRow = Math.ceil(
        Math.max(0, 5_700_000 - Buffer.byteLength(uploadCsv)) / importedCount,
      );
      reviewCells[optionalPositions[0]] += "X".repeat(additionalPerRow);
      uploadCsv = encodeUpload();
      expect(Buffer.byteLength(uploadCsv)).toBeGreaterThanOrEqual(5_700_000);
      expect(Buffer.byteLength(uploadCsv)).toBeLessThanOrEqual(5_720_000);
    }
    expect(Buffer.byteLength(uploadCsv)).toBeLessThanOrEqual(16 * 1024 * 1024);
    await pickCsv("synthetic.csv", uploadCsv);
    const prepared = prepareResponse();
    const validCompleted = measure(
      desktop ? "direct-source-registration" : "backs-warning-source-review",
    );
    await submit.click();
    const firstResponse = await prepared;
    expect(firstResponse.status()).toBe(desktop ? 201 : 200);
    let receipt = firstResponse;
    const initial = await firstResponse.json();
    expect(initial.summary.row_count).toBe(importedCount);
    if (!desktop) {
      expect(initial.status).toBe("review_required");
      expect(await workCounts()).toEqual(beforeInvalid);
      const review = dialog.getByRole("region", {
        name: "Resultado de la revisión",
      });
      await expect(
        review.getByRole("heading", { name: "Revisa los avisos del archivo" }),
      ).toBeVisible();
      expect(initial.summary.warning_count).toBeGreaterThan(0);
      expect(initial.observation_summary.key_whitespace ?? null).toBeNull();
      expect(initial.observation_summary.groups).toHaveLength(1);
      expect(initial.observation_summary.groups[0]).toMatchObject({
        code: "blank_value",
        record_count: 1,
        occurrence_count: 1,
      });
      const warning = review
        .getByLabel("Observaciones del archivo")
        .getByRole("listitem");
      await expect(warning).toHaveCount(1);
      await warning.locator("summary").click();
      const ack = dialog.getByRole("checkbox", {
        name: /He revisado los avisos/,
      });
      const register = dialog.getByRole("button", {
        name: "Registrar fuente",
        exact: true,
      });
      await expect(register).toBeDisabled();
      await ack.check();
      await contained(page, dialog);
      await contained(page, register);
      await page.screenshot({
        path: info.outputPath("csv-source-review.png"),
        animations: "disabled",
      });
      const registered = prepareResponse();
      await register.click();
      receipt = await registered;
    }
    expect(receipt.status()).toBe(201);
    const result = await receipt.json();
    expect(result.status).toBe("registered");
    expect(result.source.status).toBe("available");
    expect(result.source.row_count).toBe(importedCount);
    expect(result.source.registered_by).not.toBeNull();
    expect(result.source.registered_at).toBeTruthy();
    expect(result).not.toHaveProperty("draft");
    expect(result).not.toHaveProperty("import");
    await receipt.finished();
    await expect(dialog).toHaveCount(0);
    expect(atMaster()).toBe(true);
    await expect(
      page.getByText(/Fuente registrada\. synthetic\.csv/),
    ).toBeVisible();
    validCompleted();
    expect(await workCounts()).toEqual({
      ...beforeInvalid,
      sources: beforeInvalid.sources + 1,
    });
    const sourceUrl = `${root}/sources/${result.source.id}`;
    const persistedResponse = await page.request.get(sourceUrl + "/rows");
    expect(persistedResponse.status()).toBe(200);
    const persisted = await persistedResponse.json();
    expect(persisted.count).toBe(importedCount);
    expect(Object.values(persisted.results[0].values)).toContain(validKey);
    const lastPageResponse = await page.request.get(
      sourceUrl + `/rows?page=${Math.ceil(importedCount / 50)}&page_size=50`,
    );
    expect(lastPageResponse.status()).toBe(200);
    const lastPage = await lastPageResponse.json();
    expect(lastPage.count).toBe(importedCount);
    expect(Object.values(lastPage.results.at(-1).values)).toContain(
      desktop ? `${validKey}-${importedCount - 1}` : validKey,
    );
    if (desktop) {
      expect(result.summary.warning_count).toBe(0);
      expect(result.observation_summary.key_whitespace).toMatchObject({
        record_count: 1,
        cell_count: 1,
        fields: ["Motivo"],
      });
      const paddedField = persisted.schema.fields.find(
        (field: { source_name: string }) => field.source_name === "Motivo",
      );
      expect(persisted.results[0].values[paddedField.id]).toBe(
        reviewCells[paddedIndex],
      );
      await expect(
        page.getByText(
          /Se ignoraron los espacios al inicio o al final de los campos clave al comparar 1 registro/,
        ),
      ).toBeVisible();
    }
    const sourceRow = page
      .getByRole("row")
      .filter({ has: page.getByText("synthetic.csv", { exact: true }) });
    await expect(sourceRow).toContainText("Fuente registrada");
    await expect(sourceRow).not.toContainText("No registrado");
    await sourceRow.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: info.outputPath("csv-source-registered.png"),
      animations: "disabled",
    });
    if (desktop) {
      expect(await workCounts()).toEqual({
        ...beforeInvalid,
        sources: beforeInvalid.sources + 1,
      });
      const registrationMs = receipt.request().timing().responseEnd;
      expect(registrationMs).toBeGreaterThan(0);
      expect(registrationMs).toBeLessThanOrEqual(15_000);
      const originalSha = createHash("sha256").update(uploadCsv).digest("hex");
      expect(result.source.sha256).toBe(originalSha);
      await info.attach("csv-source-registration-measurement", {
        body: JSON.stringify({
          row_count: importedCount,
          column_count: master.headers.length,
          upload_bytes: Buffer.byteLength(uploadCsv),
          registration_ms: registrationMs,
          registration_status: receipt.status(),
          source_status: result.source.status,
          source_count_delta: 1,
          draft_count_delta: 0,
          registered_row_count: persisted.count,
          source_sha256_match: true,
          warning_count: result.summary.warning_count,
          error_count: result.summary.error_count,
        }),
        contentType: "application/json",
      });
    }
    await sourceRow.getByRole("link", { name: /Ver/ }).click();
    await expect(page).toHaveURL(
      new RegExp(`/masters/${master.id}/sources/${result.source.id}/view$`),
    );
    await expect(
      page
        .getByRole("grid", { name: "Datos de la maestra" })
        .getByText(validKey, { exact: true }),
    ).toBeVisible();
    expect(writes.filter((path) => path === root + "/drafts")).toHaveLength(0);
    expect(writes.filter((path) => path === root + "/jobs")).toHaveLength(0);
    expect(
      writes.filter((path) => path === root + "/csv-sources"),
    ).toHaveLength(6);
    expect(writes.filter((path) => path.endsWith("/confirm"))).toHaveLength(0);
    expect(writes.some((path) => path.endsWith("/publish"))).toBe(false);
    await info.attach("csv-observed-timings", {
      body: JSON.stringify({ matrix: kind, timings }),
      contentType: "application/json",
    });
  });
}
