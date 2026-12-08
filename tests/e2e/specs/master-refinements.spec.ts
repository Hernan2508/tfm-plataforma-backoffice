import { test, expect, type Page } from "@playwright/test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fillSecret } from "../sensitive";
import {
  openRefinementActor,
  closeRefinementActor,
  refinementAuthority,
  refinementCapture,
  refinementImpactEvidence,
  refinementPublicationEvidence,
} from "../master-refinement-focus";

const file = process.env.INC001_FIXTURES;
const fixture =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
test.skip(
  !fixture?.operational_masters?.matriz_unica?.registered_impact ||
    !process.env.INC001_BASE_URL,
  "Requiere cohorte nueva, contrato87 e imágenes congeladas",
);

async function get(page: Page, path: string) {
  const response = await page.request.get(`/api/v1${path}`);
  expect(response.status()).toBe(200);
  return response.json();
}
async function setupDraft(
  page: Page,
  master: { id: string; source_id: string },
  revision: number,
) {
  const csrf = await (await page.request.get("/api/v1/auth/csrf")).json();
  const response = await page.request.post(
    `/api/v1/masters/${master.id}/drafts`,
    {
      data: {
        expected_revision: revision,
        period: "2026-10",
        source_id: master.source_id,
      },
      headers: { "X-CSRFToken": csrf.csrf_token },
    },
  );
  expect(response.status()).toBe(201);
  return response.json();
}
async function edit(
  page: Page,
  rowId: string,
  fieldId: string,
  label: string,
  value: string,
) {
  const cell = page.locator(
    `td[data-row-id="${rowId}"][data-field-id="${fieldId}"] .master-cell`,
  );
  await cell.scrollIntoViewIfNeeded();
  await cell.press("Enter");
  const input = page.getByLabel(`Valor de ${label}`, { exact: true });
  await input.fill(value);
  await input.press("Enter");
  await expect(cell).toContainText(value);
}
async function modes(
  page: Page,
  work: (width: number, theme: string) => Promise<void>,
) {
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
    for (const theme of ["light", "dark"]) {
      const toggle = page.getByRole("button", {
        name: /^Activar tema (claro|oscuro)$/,
      });
      await expect(toggle).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== theme)
        await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await work(width, theme);
    }
  }
}
async function dictionary(
  page: Page,
  label: string,
  check: (modal: ReturnType<Page["getByRole"]>) => Promise<void>,
) {
  const trigger = page.getByRole("button", {
    name: `Definición de ${label}`,
    exact: true,
  });
  await trigger.scrollIntoViewIfNeeded();
  await trigger.focus();
  await trigger.press("Enter");
  const modal = page.getByRole("dialog", {
    name: "Diccionario de columnas",
    exact: true,
  });
  await expect(modal).toBeVisible();
  await expect(modal.getByRole("textbox")).toHaveCount(0);
  await check(modal);
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(trigger).toBeFocused();
}

test("Maestras uso columnas visual legible", async ({ page }, info) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(10_000);
  const master = fixture.operational_masters.matriz_unica;
  await openRefinementActor(page, fixture.profiles.master_owner);
  const tree = await get(page, `/masters/${master.id}/periods`);
  const draft = tree.results
    .flatMap(
      (year: {
        periods: Array<{ drafts: Array<{ id: string; status: string }> }>;
      }) => year.periods,
    )
    .flatMap(
      (period: { drafts: Array<{ id: string; status: string }> }) =>
        period.drafts,
    )
    .find((item: { status: string }) => item.status === "draft");
  expect(draft).toBeTruthy();
  await page.goto(`/masters/${master.id}/drafts/${draft.id}`);
  await page
    .locator("summary")
    .filter({ hasText: /^Cambiar estructura de columnas$/ })
    .click();
  const impact = page.getByRole("region", {
    name: "Uso de las columnas",
    exact: true,
  });
  await expect(impact).toContainText("Usos registrados: 51");
  const secondPage = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname.endsWith(`/drafts/${draft.id}/impact`) &&
      url.searchParams.get("page") === "2"
    );
  });
  await impact.getByRole("button", { name: "Siguiente", exact: true }).click();
  expect((await secondPage).status()).toBe(200);
  await expect(impact.locator("tbody tr")).toHaveCount(1);
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
    for (const mode of width === 320 ? ["light", "dark"] : ["light"]) {
      const toggle = page.getByRole("button", {
        name: /^Activar tema (claro|oscuro)$/,
      });
      await expect(toggle).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== mode)
        await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
      await page.evaluate(() => document.fonts.ready);
      await impact.scrollIntoViewIfNeeded();
      const viewport = impact.locator(".table-scroll");
      const words = await impact.locator("th").evaluateAll((headers) =>
        headers.flatMap((header) => {
          const node = header.firstChild!;
          return [...(node.textContent ?? "").matchAll(/\S+/g)].map((match) => {
            const range = document.createRange();
            range.setStart(node, match.index!);
            range.setEnd(node, match.index! + match[0].length);
            return { word: match[0], lines: range.getClientRects().length };
          });
        }),
      );
      for (const word of words)
        expect
          .soft(word.lines, `Encabezado legible ${word.word}/${width}`)
          .toBe(1);
      const pagerMetrics = await impact
        .locator(".pagination")
        .evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          return [...element.children].map((child) => {
            const box = child.getBoundingClientRect();
            return {
              left: box.left,
              right: box.right,
              contained: box.left >= bounds.left && box.right <= bounds.right,
            };
          });
        });
      for (const control of pagerMetrics)
        expect
          .soft(control.contained, `Paginador contenido ${width}/${mode}`)
          .toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await viewport.evaluate((element) => {
        element.scrollLeft = 0;
      });
      await impact.screenshot({
        path: info.outputPath(`uso-${width}-${mode}-columnas.png`),
        animations: "disabled",
      });
      const scrolling = await viewport.evaluate((element) => ({
        client: element.clientWidth,
        scroll: element.scrollWidth,
      }));
      if (width === 320)
        expect(scrolling.scroll).toBeGreaterThan(scrolling.client);
      await viewport.evaluate((element) => {
        element.scrollLeft = element.scrollWidth;
      });
      await expect(
        impact.getByText("Compatible", { exact: true }).first(),
      ).toBeInViewport();
      await impact.screenshot({
        path: info.outputPath(`uso-${width}-${mode}-compatibilidad.png`),
        animations: "disabled",
      });
      process.stdout.write(
        `Uso visual ${width}/${mode}: ${JSON.stringify({ scrolling, pagerMetrics })}\n`,
      );
    }
  }
  await closeRefinementActor(page);
});

test("Maestras diez afinados cuatro roles focal", async ({ page }, info) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(10_000);
  const master = fixture.operational_masters.matriz_unica;
  const operator = fixture.team_profiles.operator,
    supervisor = fixture.profiles.master_owner;
  const metadata = {
    description:
      "Definición explícita QA para interpretar la columna informativa sin convertir su descripción en una regla nueva de validación ni inferir datos de otras filas.",
    format_hint: "Texto informativo; conservar valores originales",
    example: "EJEMPLO-QA-001",
  };
  const capture = (name: string, theme: string) =>
    refinementCapture(page, info.outputPath.bind(info), name, theme);

  await openRefinementActor(page, operator);
  const authority = await refinementAuthority(page, master.id, "operator");
  const sourceBefore = await get(
    page,
    `/masters/${master.id}/sources/${master.source_id}/rows`,
  );
  let draft = await setupDraft(page, master, authority.revision);
  const draftPath = `/masters/${master.id}/drafts/${draft.id}`;
  await page.goto(draftPath);
  await expect(page.locator(".master-workflow")).toContainText(
    "Preparar datos",
  );
  await expect(
    page
      .locator("summary")
      .filter({ hasText: "Cambiar estructura de columnas" }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Subir Excel o CSV", exact: true })
    .click();
  const upload = page.getByRole("dialog", {
    name: "Subir Excel o CSV",
    exact: true,
  });
  await upload.getByLabel("Archivo CSV o XLSX", { exact: true }).setInputFiles({
    name: "qa-cuatro-roles.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(master.csv, "base64"),
  });
  await page.evaluate(() => {
    const state = window as unknown as {
      qaProgress: Array<{
        label: string | null;
        value: string | null;
        max: string | null;
      }>;
      qaProgressObserver: MutationObserver;
    };
    state.qaProgress = [];
    state.qaProgressObserver = new MutationObserver(() => {
      const progress = document.querySelector(".transfer-status progress");
      if (progress)
        state.qaProgress.push({
          label: progress.getAttribute("aria-label"),
          value: progress.getAttribute("value"),
          max: progress.getAttribute("max"),
        });
    });
    state.qaProgressObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
    });
  });
  const imported = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1${draftPath}/imports` &&
      response.request().method() === "POST",
  );
  await upload
    .getByRole("button", { name: "Previsualizar archivo", exact: true })
    .click();
  const importedResponse = await imported;
  expect(importedResponse.status()).toBe(201);
  let preview = await importedResponse.json();
  const previewPath = `${draftPath}/imports/${preview.id}`;
  await expect(page).toHaveURL(new RegExp(`${previewPath}$`));
  const progress = await page.evaluate(() => {
    const state = window as unknown as {
      qaProgress: Array<{
        label: string | null;
        value: string | null;
        max: string | null;
      }>;
      qaProgressObserver: MutationObserver;
    };
    state.qaProgressObserver.disconnect();
    return state.qaProgress;
  });
  for (const item of progress.filter(
    (item) => item.label === "Procesando en el servidor",
  ))
    expect(item.value).toBeNull();
  await info.attach("progreso-observado", {
    body: JSON.stringify(progress),
    contentType: "application/json",
  });
  writeFileSync(
    info.outputPath("progreso-observado.json"),
    JSON.stringify(progress),
  );
  const rows = await get(page, `${previewPath}/rows`);
  expect(rows.count).toBe(4);
  const previewSchema = (await get(page, previewPath)).schema;
  const note = previewSchema.fields.find(
    (field: { source_name: string }) => field.source_name === "Nota_QA",
  );
  const reason = previewSchema.fields.find(
    (field: { source_name: string }) => field.source_name === "Motivo",
  );
  await expect(page.locator(".master-grid tbody tr")).toHaveCount(4);
  const pending = process.env.INC001_REFINEMENT_PHASE === "pending";
  if (!pending)
    await modes(page, async (width, theme) => {
      const issues = page.locator(".master-import-guide");
      await expect(issues).toContainText("Incidencias");
      const references = issues
        .locator("summary")
        .filter({ hasText: "Ver referencias afectadas" })
        .first();
      if (await references.count()) {
        await references.click();
        await expect(issues).toContainText("muestra");
      }
      await issues.scrollIntoViewIfNeeded();
      await capture(`${width}-operador-diagnosticos`, theme);
    });
  await edit(
    page,
    rows.results[0].id,
    reason.id,
    "Motivo",
    "QA Motivo corregido",
  );
  await edit(
    page,
    rows.results[3].id,
    reason.id,
    "Motivo",
    "QA Motivo distinto",
  );
  await edit(
    page,
    rows.results[0].id,
    note.id,
    "Nota_QA",
    "QA antes y después explícitos",
  );
  await modes(page, async (width, theme) => {
    await dictionary(page, "Nota_QA", async (modal) => {
      await expect(modal).toContainText("Sin descripción registrada");
      await capture(`${width}-operador-diccionario-buffer`, theme);
    });
    await expect(
      page.locator(
        `td[data-row-id="${rows.results[0].id}"][data-field-id="${note.id}"]`,
      ),
    ).toContainText("QA antes y después explícitos");
    const review = page.locator(".master-change-review");
    if ((await review.getAttribute("open")) === null)
      await review.locator("summary").click();
    await expect(review).toContainText("QA antes y después explícitos");
    await expect(review).toContainText(rows.results[0].values[note.id]);
    await review.scrollIntoViewIfNeeded();
    await capture(`${width}-operador-antes-despues`, theme);
  });
  const saved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1${previewPath}/rows/batch` &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "Guardar cambios", exact: true })
    .click();
  expect((await saved).status()).toBe(200);
  await expect(page.locator(".master-change-review")).toHaveCount(0);
  const revalidated = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1${previewPath}/validate`,
  );
  await page
    .getByRole("button", { name: "Revalidar previsualización", exact: true })
    .click();
  const valid = await revalidated;
  expect(valid.status()).toBe(200);
  preview = await valid.json();
  expect(preview.can_confirm).toBe(true);
  await page.getByRole("button", { name: "3. Confirmar", exact: true }).click();
  await page
    .getByRole("checkbox", {
      name: /^Confirmo reemplazar las filas del borrador/,
    })
    .check();
  const confirmed = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1${previewPath}/confirm`,
  );
  await page
    .getByRole("button", {
      name: "Confirmar reemplazo del borrador",
      exact: true,
    })
    .click();
  expect((await confirmed).status()).toBe(200);
  await expect(page).toHaveURL(new RegExp(`${draftPath}$`));
  const validated = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1${draftPath}/validate`,
  );
  await page
    .getByRole("button", { name: "Validar borrador", exact: true })
    .click();
  expect((await validated).status()).toBe(200);
  await expect(
    page.getByRole("button", { name: "Publicar versión", exact: true }),
  ).toHaveCount(0);
  await closeRefinementActor(page);

  await openRefinementActor(page, supervisor);
  const owner = await refinementAuthority(page, master.id, "supervisor");
  expect(
    owner.responsibles.some(
      (person: { id: string }) => person.id === supervisor.id,
    ),
  ).toBe(true);
  await page.goto(draftPath);
  draft = await get(page, draftPath);
  const structure = page.locator("details").filter({
    has: page
      .locator("summary")
      .filter({ hasText: /^Cambiar estructura de columnas$/ }),
  });
  const impactFirst = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1${draftPath}/impact`,
  );
  await structure.locator("summary").first().click();
  refinementImpactEvidence(await (await impactFirst).json(), {
    masterId: master.id,
    draftId: draft.id,
    revision: draft.revision,
    fieldId: master.registered_impact.field_id,
  });
  await structure
    .getByLabel("Cambio de estructura", { exact: true })
    .selectOption("metadata");
  await structure
    .getByLabel("Columna a modificar", { exact: true })
    .selectOption(note.id);
  await structure
    .getByLabel("Descripción registrada", { exact: true })
    .fill(metadata.description);
  await structure
    .getByLabel("Formato orientativo", { exact: true })
    .fill(metadata.format_hint);
  await structure
    .getByLabel("Ejemplo explícito o sintético", { exact: true })
    .fill(metadata.example);
  await fillSecret(
    structure.getByLabel("Contraseña actual", { exact: true }),
    supervisor.password,
  );
  await structure
    .getByRole("checkbox", { name: /^He revisado la columna afectada/ })
    .check();
  const schemaSaved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        `/api/v1${draftPath}/fields/${note.id}` &&
      response.request().method() === "PATCH",
  );
  await structure
    .getByRole("button", { name: "Confirmar cambio de columnas", exact: true })
    .click();
  expect((await schemaSaved).status()).toBe(200);
  draft = await get(page, draftPath);
  expect(
    draft.schema.fields.find((field: { id: string }) => field.id === note.id),
  ).toMatchObject(metadata);
  expect(
    (await get(page, `/masters/${master.id}/sources/${master.source_id}/rows`))
      .schema.fields,
  ).toEqual(sourceBefore.schema.fields);
  const impact = page.getByRole("region", {
    name: "Uso de las columnas",
    exact: true,
  });
  await expect(impact).toContainText("Usos registrados: 51");
  const pageTwo = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === `/api/v1${draftPath}/impact` &&
      url.searchParams.get("page") === "2"
    );
  });
  await impact.getByRole("button", { name: "Siguiente", exact: true }).click();
  const second = await pageTwo;
  expect(second.status()).toBe(200);
  const secondBody = await second.json();
  refinementImpactEvidence(secondBody, {
    masterId: master.id,
    draftId: draft.id,
    revision: draft.revision,
    fieldId: master.registered_impact.field_id,
  });
  expect(secondBody.results).toHaveLength(1);
  await modes(page, async (width, theme) => {
    await dictionary(page, "Nota_QA", async (modal) => {
      await expect(modal).toContainText(metadata.description);
      await expect(modal).toContainText(metadata.example);
      await capture(`${width}-supervisor-metadata`, theme);
    });
    await impact.scrollIntoViewIfNeeded();
    await expect(impact.locator("tbody tr")).toHaveCount(1);
    await capture(`${width}-supervisor-uso-pagina2`, theme);
  });
  const ownerValidated = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1${draftPath}/validate`,
  );
  await page
    .getByRole("button", { name: "Validar borrador", exact: true })
    .click();
  const validation = await ownerValidated;
  expect(validation.status()).toBe(200);
  expect((await validation.json()).can_publish).toBe(true);
  await page
    .getByLabel("Motivo de publicación", { exact: true })
    .fill("QA cuatro roles y diez afinados, datos exclusivamente sintéticos");
  await page
    .getByRole("checkbox", { name: /^He revisado el periodo 2026-10/ })
    .check();
  const published = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1${draftPath}/publish`,
  );
  await page
    .getByRole("button", { name: "Publicar versión", exact: true })
    .click();
  const publication = await published;
  expect(publication.status()).toBe(200);
  const version = await publication.json();
  const expectedNotice = {
    masterId: master.id,
    masterName: master.name,
    period: "2026-10",
    versionId: version.id,
  };
  let notice: Parameters<typeof refinementPublicationEvidence>[0] | undefined;
  await expect
    .poll(async () => {
      notice = (await get(page, "/notifications")).results.find(
        (item: { master_context: { version_id: string } | null }) =>
          item.master_context?.version_id === version.id,
      );
      return Boolean(notice);
    })
    .toBe(true);
  refinementPublicationEvidence(notice!, expectedNotice);
  await page
    .getByRole("button", { name: "Notificaciones", exact: true })
    .click();
  const inbox = page.getByRole("dialog", {
    name: "Notificaciones",
    exact: true,
  });
  const notification = inbox
    .locator(".notifications-history li")
    .filter({ hasText: master.name });
  await expect(notification).toContainText("2026-10");
  await notification.getByRole("link").click();
  await expect(page).toHaveURL(
    new RegExp(`/masters/${master.id}/versions/${version.id}`),
  );
  await closeRefinementActor(page);

  await openRefinementActor(page, fixture.profiles.master_reader);
  await refinementAuthority(page, master.id, "viewer");
  await page.goto(`/masters/${master.id}/versions/${version.id}/view`);
  await expect(page.locator(".master-grid tbody tr")).toHaveCount(4);
  await expect(
    page.getByRole("button", { name: "Guardar cambios", exact: true }),
  ).toHaveCount(0);
  const versionRows = await get(
    page,
    `/masters/${master.id}/versions/${version.id}`,
  );
  expect(
    versionRows.schema.fields.find(
      (field: { id: string }) => field.id === note.id,
    ),
  ).toMatchObject(metadata);
  await modes(page, async (width, theme) => {
    await dictionary(page, "Nota_QA", async (modal) => {
      await expect(modal).toContainText(metadata.example);
      await capture(`${width}-visor-diccionario`, theme);
    });
  });
  await closeRefinementActor(page);
  await openRefinementActor(page, fixture.team_profiles.admin);
  await refinementAuthority(page, master.id, "admin");
  await page.goto(draftPath);
  await expect(
    page.getByRole("button", { name: "Publicar versión", exact: true }),
  ).toHaveCount(0);
  await expect(
    page
      .locator("summary")
      .filter({ hasText: /^Cambiar estructura de columnas$/ }),
  ).toHaveCount(0);
  await closeRefinementActor(page);
});

test("Maestras afinados cierre Visor Admin pendiente", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(10_000);
  const master = fixture.operational_masters.matriz_unica;
  await openRefinementActor(page, fixture.profiles.master_reader);
  await refinementAuthority(page, master.id, "viewer");
  const tree = await get(page, `/masters/${master.id}/periods`);
  const period = tree.results
    .flatMap(
      (year: {
        periods: Array<{
          period: string;
          versions: Array<{ id: string; source_draft_id: string }>;
        }>;
      }) => year.periods,
    )
    .find((item: { period: string }) => item.period === "2026-10");
  expect(period.versions).toHaveLength(1);
  const version = period.versions[0];
  const detail = await get(
    page,
    `/masters/${master.id}/versions/${version.id}`,
  );
  const field = detail.schema.fields.find(
    (item: { source_name: string }) => item.source_name === "Nota_QA",
  );
  expect(field.description).toContain("Definición explícita QA");
  expect(field.example).toBe("EJEMPLO-QA-001");
  await page.goto(`/masters/${master.id}/versions/${version.id}/view`);
  await expect(page.locator(".master-grid tbody tr")).toHaveCount(4);
  await expect(
    page.getByRole("button", { name: "Guardar cambios", exact: true }),
  ).toHaveCount(0);
  await modes(page, async (width, theme) => {
    await dictionary(page, "Nota_QA", async (modal) => {
      await expect(modal).toContainText(field.description);
      await expect(modal).toContainText(field.example);
      await refinementCapture(
        page,
        info.outputPath.bind(info),
        `${width}-visor-diccionario`,
        theme,
      );
    });
  });
  await closeRefinementActor(page);
  await openRefinementActor(page, fixture.team_profiles.admin);
  await refinementAuthority(page, master.id, "admin");
  await page.goto(`/masters/${master.id}/drafts/${version.source_draft_id}`);
  await expect(page.locator(".master-grid tbody tr")).toHaveCount(4);
  await expect(
    page.getByRole("button", { name: "Publicar versión", exact: true }),
  ).toHaveCount(0);
  await expect(
    page
      .locator("summary")
      .filter({ hasText: /^Cambiar estructura de columnas$/ }),
  ).toHaveCount(0);
  await modes(page, async (width, theme) => {
    await page.locator(".master-workflow").scrollIntoViewIfNeeded();
    await refinementCapture(
      page,
      info.outputPath.bind(info),
      `${width}-admin-sin-atajo-publicacion`,
      theme,
    );
  });
  await closeRefinementActor(page);
});
