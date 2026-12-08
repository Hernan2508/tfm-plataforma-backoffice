import { checkExcelV2MockFocus } from "../master-sheet-v2-focus";
import { test, expect, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { fillSecret, logoutFromMenu } from "../sensitive";
import { masterFocus } from "../master-focus";
import { responsibilityPickerFocus } from "../master-responsibility-picker-focus";
import {
  checkSheetViewControls,
  checkPendingReview,
} from "../master-sheet-view-focus";
import { checkComparison, checkImportSteps } from "../master-comparison-focus";
import { uxVisualRecheck } from "../master-ux-visual-recheck";

const file = process.env.INC001_FIXTURES;
const fixture =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
test.skip(
  !fixture?.operational_masters || !process.env.INC001_BASE_URL,
  "Requiere nueva entrega Maestras, cohorte operacional sintética y ventana QA",
);

async function capture(
  page: Page,
  outputPath: (name: string) => string,
  state: string,
) {
  await expect(page.locator("footer")).toHaveCount(0);
  for (const theme of ["light", "dark"] as const) {
    const toggle = page.getByRole("button", {
      name: theme === "light" ? "Activar tema claro" : "Activar tema oscuro",
      exact: true,
    });
    if (await toggle.isVisible()) await toggle.click();
    await page.evaluate(() => window.scrollTo(0, 0));
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: outputPath(`${state}-${theme}-viewport.png`),
    });
    const sheet = page.locator(".master-sheet");
    if (await sheet.isVisible())
      await sheet.screenshot({
        path: outputPath(`${state}-${theme}-editor.png`),
        style: ".topbar, .workspace-sidebar { visibility: hidden !important; }",
      });
  }
  await page
    .getByRole("button", { name: "Activar tema claro", exact: true })
    .click();
}

async function sheetGeometry(page: Page) {
  return page.locator(".master-sheet").evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const main = document.querySelector<HTMLElement>("main#content")!;
    const mainRect = main.getBoundingClientRect();
    const viewport = element.querySelector<HTMLElement>(".master-grid-scroll")!;
    let opacity = 1;
    for (let node: Element | null = viewport; node; node = node.parentElement)
      opacity *= Number(getComputedStyle(node).opacity);
    return {
      top: rect.top + scrollY,
      viewportTop: rect.top,
      contentTop: rect.top - mainRect.top + main.scrollTop,
      contentScroll: main.scrollTop,
      height: rect.height,
      pageScroll: scrollY,
      insideScroll: viewport.scrollTop,
      horizontalScroll: viewport.scrollLeft,
      opacity,
    };
  });
}

function expectStableSheet(
  before: Awaited<ReturnType<typeof sheetGeometry>>,
  after: Awaited<ReturnType<typeof sheetGeometry>>,
) {
  for (const key of [
    "top",
    "viewportTop",
    "contentTop",
    "contentScroll",
    "height",
    "pageScroll",
    "insideScroll",
    "horizontalScroll",
  ] as const)
    expect(Math.abs(after[key] - before[key]), key).toBeLessThanOrEqual(2);
  expect(after.opacity).toBeGreaterThan(0);
}

async function postSetup(page: Page, path: string, data: unknown) {
  const csrf = await (await page.request.get("/api/v1/auth/csrf")).json();
  try {
    return await page.request.post("/api/v1" + path, {
      data,
      headers: { "X-CSRFToken": csrf.csrf_token },
    });
  } catch {
    throw new Error(
      "Preparación API de maestra fallida; credenciales y headers omitidos.",
    );
  }
}

async function login(page: Page, role: string) {
  const actor =
    role === "activity_operator"
      ? fixture.team_profiles.operator
      : fixture.profiles[role];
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
}

test("Maestras staging inválido corregir retirar validar confirmar publicar y conservar columna histórica", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  const master = fixture.operational_masters.matriz_unica;
  await login(page, "master_owner");
  await page.goto(`/masters/${master.id}`);
  await expect(
    page.getByRole("heading", { name: master.name, exact: true }),
  ).toBeVisible();
  await page
    .locator("summary")
    .filter({ hasText: /^Octubre 2026/ })
    .click();
  await capture(page, info.outputPath.bind(info), "arbol-maestra");
  await page
    .getByRole("button", { name: "Revisar importación", exact: true })
    .click();
  await expect(
    page.getByLabel("Periodo del borrador", { exact: true }),
  ).toHaveValue("2026-10");
  const created = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        `/api/v1/masters/${master.id}/drafts` &&
      response.request().method() === "POST",
  );
  const previewed = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.startsWith(
        `/api/v1/masters/${master.id}/drafts/`,
      ) &&
      new URL(response.url()).pathname.endsWith("/imports") &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "Preparar revisión de fuente", exact: true })
    .click();
  const createResponse = await created;
  expect(createResponse.status()).toBe(201);
  const draft = await createResponse.json();
  const draftPath = `/masters/${master.id}/drafts/${draft.id}`;
  const before = await (
    await page.request.get(`/api/v1${draftPath}/rows`)
  ).json();
  expect(before.count).toBe(0);
  const previewResponse = await previewed;
  expect(previewResponse.status()).toBe(201);
  let preview = await previewResponse.json();
  expect(preview.source_id).toBe(master.source_id);
  expect(preview.can_confirm).toBe(false);
  expect(preview.row_count).toBe(4);
  expect(
    (await (await page.request.get(`/api/v1${draftPath}/rows`)).json()).count,
  ).toBe(0);
  const previewPath = `${draftPath}/imports/${preview.id}`;
  await expect(page).toHaveURL(new RegExp(`${previewPath}$`));
  const confirm = page.getByRole("button", {
    name: "Confirmar reemplazo del borrador",
    exact: true,
  });
  await expect(confirm).toBeDisabled();
  await capture(page, info.outputPath.bind(info), "staging-duplicados");
  const search = page.getByLabel("Buscar en las filas", { exact: true });
  await search.fill("QA");
  const searchButton = page.getByRole("button", {
    name: "Buscar filas",
    exact: true,
  });
  await searchButton.scrollIntoViewIfNeeded();
  const beforeFilter = await sheetGeometry(page);
  let release: () => void = () => {};
  let entered: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const intercepted = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const pattern = `**/api/v1${previewPath}/rows**`;
  await page.route(pattern, async (route) => {
    if (new URL(route.request().url()).searchParams.get("q") !== "QA")
      return route.continue();
    entered();
    await held;
    await route.continue();
  });
  const filtered = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1${previewPath}/rows` &&
      new URL(response.url()).searchParams.get("q") === "QA",
  );
  try {
    await searchButton.click();
    await intercepted;
    await expect(page.locator(".master-grid tbody tr").first()).toBeVisible();
    expectStableSheet(beforeFilter, await sheetGeometry(page));
    await page.screenshot({
      path: info.outputPath("staging-filtro-durante.png"),
    });
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
  expect((await filtered).status()).toBe(200);
  await expect(page.locator(".master-sheet")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  expectStableSheet(beforeFilter, await sheetGeometry(page));
  const cell = page.getByRole("button", { name: /^SubNivel, fila 3:/ });
  await cell.scrollIntoViewIfNeeded();
  await cell.focus();
  await cell.press("ArrowRight");
  await expect(
    page.getByRole("button", { name: /^Estado_Tematico, fila 3:/ }),
  ).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(cell).toBeFocused();
  const beforeEdit = await sheetGeometry(page);
  await cell.press("Enter");
  await expect(
    page.getByLabel("Valor de SubNivel", { exact: true }),
  ).toBeFocused();
  expectStableSheet(beforeEdit, await sheetGeometry(page));
  await page
    .getByLabel("Valor de SubNivel", { exact: true })
    .fill("QA SubNivel corregido");
  const edited = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.startsWith(
        `/api/v1${previewPath}/rows/`,
      ) && response.request().method() === "PATCH",
  );
  await page.getByLabel("Valor de SubNivel", { exact: true }).press("Enter");
  expect((await edited).status()).toBe(200);
  await expect(
    page.getByRole("button", {
      name: "SubNivel, fila 3: QA SubNivel corregido",
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.locator(".master-sheet")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  expectStableSheet(beforeEdit, await sheetGeometry(page));
  await page
    .getByRole("button", { name: "Retirar fila 4", exact: true })
    .click();
  const removal = page.getByRole("dialog", {
    name: "Confirmar retirada de fila",
    exact: true,
  });
  await expect(removal).toBeVisible();
  const retired = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.startsWith(
        `/api/v1${previewPath}/rows/`,
      ) && response.request().method() === "DELETE",
  );
  await removal
    .getByRole("button", { name: "Confirmar retirada de fila", exact: true })
    .click();
  expect((await retired).status()).toBe(200);
  await expect(removal).not.toBeVisible();
  const validated = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1${previewPath}/validate`,
  );
  await page
    .getByRole("button", { name: "Revalidar previsualización", exact: true })
    .click();
  preview = await (await validated).json();
  expect(preview.can_confirm).toBe(true);
  await page
    .getByLabel(
      "Confirmo reemplazar las filas del borrador con esta previsualización validada. No se publica ni se modifica el archivo original.",
      { exact: true },
    )
    .check();
  const confirmed = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1${previewPath}/confirm`,
  );
  await confirm.click();
  const confirmResponse = await confirmed;
  expect(confirmResponse.status()).toBe(200);
  expect((await confirmResponse.json()).import.status).toBe("confirmed");
  await page.goto(draftPath);
  expect(
    (await (await page.request.get(`/api/v1${draftPath}/rows`)).json()).count,
  ).toBe(3);
  await capture(page, info.outputPath.bind(info), "borrador-confirmado");
  const draftValidated = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1${draftPath}/validate`,
  );
  await page
    .getByRole("button", { name: "Validar borrador", exact: true })
    .click();
  expect((await (await draftValidated).json()).can_publish).toBe(true);
  const readyDraft = await (
    await page.request.get(`/api/v1${draftPath}`)
  ).json();
  expect(readyDraft.validated_revision).toBe(readyDraft.revision);
  await page
    .getByLabel("Motivo de publicación", { exact: true })
    .fill("Validación QA sintética completa");
  await page
    .getByLabel(
      "He revisado el periodo 2026-10, el contenido y la estructura de esta revisión.",
      { exact: true },
    )
    .check();
  const published = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1${draftPath}/publish`,
  );
  await page
    .getByRole("button", { name: "Publicar versión", exact: true })
    .click();
  const publishResponse = await published;
  expect(publishResponse.status()).toBe(200);
  const version = await publishResponse.json();
  const versionPath = `/masters/${master.id}/versions/${version.id}`;
  await expect(page).toHaveURL(new RegExp(`${versionPath}$`));
  const history = await (
    await page.request.get(`/api/v1${versionPath}/rows`)
  ).json();
  expect(history.count).toBe(3);
  await capture(page, info.outputPath.bind(info), "version-publicada");
  const detail = await (
    await page.request.get(`/api/v1/masters/${master.id}`)
  ).json();
  const cloned = await postSetup(page, `/masters/${master.id}/drafts`, {
    expected_revision: detail.revision,
    period: "2026-10",
    base_version_id: version.id,
  });
  expect(cloned.status()).toBe(201);
  const nextDraft = await cloned.json();
  await page.goto(`/masters/${master.id}/drafts/${nextDraft.id}`);
  await page.getByText("Gestionar columnas", { exact: true }).click();
  await page
    .getByLabel("Cambio de estructura", { exact: true })
    .selectOption("retire");
  const note = nextDraft.schema.fields.find(
    (field: { source_name: string }) => field.source_name === "Nota_QA",
  );
  await page
    .getByLabel("Columna a modificar", { exact: true })
    .selectOption(note.id);
  await fillSecret(
    page.getByLabel("Contraseña actual", { exact: true }),
    fixture.profiles.master_owner.password,
  );
  await page
    .getByLabel(
      "He revisado la columna afectada y el efecto sobre el borrador y sus consumidores.",
      { exact: true },
    )
    .check();
  const changed = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith(`/fields/${note.id}`) &&
      response.request().method() === "PATCH",
  );
  await page
    .getByRole("button", { name: "Confirmar cambio de columnas", exact: true })
    .click();
  expect((await changed).status()).toBe(200);
  await expect(
    page.getByLabel("Contraseña actual", { exact: true }),
  ).toHaveValue("");
  await expect(page.getByRole("columnheader", { name: /Nota_QA/ })).toHaveCount(
    0,
  );
  expect(
    await (await page.request.get(`/api/v1${versionPath}/rows`)).json(),
  ).toEqual(history);
  await page.goto(versionPath);
  await expect(
    page.getByRole("columnheader", { name: /Nota_QA/ }),
  ).toBeVisible();
  await capture(
    page,
    info.outputPath.bind(info),
    "historia-columna-conservada",
  );
});

test("Maestras UX hoja vistas resumen wizard y comparador", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  if (info.project.name === "mobile")
    await page.setViewportSize({ width: 320, height: 844 });
  const master = fixture.operational_masters.backs_agrupados;
  test.skip(!master.comparison, "Requiere cohorte sintética del comparador");
  await login(page, "master_owner");
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      /\/api\/v1\/masters/.test(request.url()) &&
      ["POST", "PATCH", "PUT", "DELETE"].includes(request.method())
    )
      writes.push(request.method());
  });
  await uxVisualRecheck(page, info, master);
  expect(writes).toEqual([]);
});
test("Maestras focal selector responsables modal y busqueda", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  if (info.project.name === "mobile")
    await page.setViewportSize({ width: 320, height: 844 });
  await login(page, "master_owner");
  await responsibilityPickerFocus(
    page,
    info,
    fixture.operational_masters.backs_agrupados,
    fixture.responsibility_qa.candidate_name,
  );
});

test("Maestras focal hoja local batch agregar descartar y primera fila", async ({
  page,
}, info) => {
  test.setTimeout(150_000);
  const master = fixture.operational_masters.backs_agrupados;
  test.skip(!master.paged_source, "Requiere fuente sintética paginada propia");
  await masterFocus(page, info, master, (role) => login(page, role));
});

test("Maestras visual lectura cards sin recorte", async ({ page }, info) => {
  test.setTimeout(90_000);
  await login(page, "master_owner");
  const master = fixture.operational_masters.backs_agrupados;
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      /\/api\/v1\/masters/.test(request.url()) &&
      ["POST", "PATCH", "PUT", "DELETE"].includes(request.method())
    )
      writes.push(request.method());
  });
  await page.goto(`/masters/${master.id}/sources/${master.source_id}/view`);
  const main = page.locator("main#content");
  await expect(
    main.getByRole("heading", { name: "Datos", exact: true }),
  ).toBeVisible();
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      const toggle = page.getByRole("button", {
        name: theme === "light" ? "Activar tema claro" : "Activar tema oscuro",
        exact: true,
      });
      if (await toggle.isVisible()) await toggle.click();
      for (const [name, selector] of [
        ["informacion", ".master-document-info"],
        ["datos", ".master-document-data"],
      ]) {
        const card = main.locator(selector);
        await card.locator("h2").scrollIntoViewIfNeeded();
        const metrics = await card.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const parent = element.parentElement!.getBoundingClientRect();
          const texts = Array.from(
            element.querySelectorAll(
              "h2, .master-document-description, dt, dd, .master-data-heading p",
            ),
          ).map((text) => {
            const range = document.createRange();
            range.selectNodeContents(text);
            return {
              text: text.textContent,
              overflow: text.scrollWidth > text.clientWidth + 1,
              contained: Array.from(range.getClientRects()).every(
                (line) => line.left >= rect.left && line.right <= rect.right,
              ),
            };
          });
          return {
            x: rect.x,
            width: rect.width,
            parentX: parent.x,
            parentWidth: parent.width,
            overflow: element.scrollWidth > element.clientWidth + 1,
            texts,
          };
        });
        console.log(`Read ${width}-${theme}-${name}:`, JSON.stringify(metrics));
        await page.screenshot({
          path: info.outputPath(`lectura-${width}-${theme}-${name}.png`),
          animations: "disabled",
        });
        expect(metrics.x).toBeGreaterThanOrEqual(0);
        expect(metrics.x + metrics.width).toBeLessThanOrEqual(width);
        expect(metrics.x).toBeGreaterThanOrEqual(metrics.parentX);
        expect(metrics.x + metrics.width).toBeLessThanOrEqual(
          metrics.parentX + metrics.parentWidth,
        );
        expect(metrics.overflow).toBe(false);
        for (const text of metrics.texts) {
          expect(text.overflow, text.text ?? "").toBe(false);
          expect(text.contained, text.text ?? "").toBe(true);
        }
      }
      if (width === 320) {
        const columns = await main
          .locator(".master-document-metadata > div")
          .evaluateAll((elements) =>
            elements.map((element) => element.getBoundingClientRect().x),
          );
        expect(Math.max(...columns) - Math.min(...columns)).toBeLessThanOrEqual(
          1,
        );
        const grid = main.locator(".master-grid-scroll");
        expect(
          await grid.evaluate((element) => {
            element.scrollLeft = element.scrollWidth;
            return element.scrollLeft;
          }),
        ).toBeGreaterThan(0);
        await grid.evaluate((element) => {
          element.scrollLeft = 0;
        });
      }
    }
  }
  expect(writes).toEqual([]);
});

test("Maestras visual titulo ultima modificacion desktop", async ({
  page,
}, info) => {
  await login(page, "master_owner");
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      /\/api\/v1\/masters/.test(request.url()) &&
      ["POST", "PATCH", "PUT", "DELETE"].includes(request.method())
    )
      writes.push(request.method());
  });
  await page.goto(`/masters/${fixture.operational_masters.backs_agrupados.id}`);
  const light = page.getByRole("button", {
    name: "Activar tema claro",
    exact: true,
  });
  if (await light.isVisible()) await light.click();
  const scroll = page.locator(".master-versions-scroll").first();
  const header = scroll.getByRole("columnheader", {
    name: "Última modificación",
    exact: true,
  });
  await header.scrollIntoViewIfNeeded();
  const metrics = await header.evaluate((element) => {
    const style = getComputedStyle(element);
    const range = document.createRange();
    range.selectNodeContents(element);
    return {
      whiteSpace: style.whiteSpace,
      wordBreak: style.wordBreak,
      overflowWrap: style.overflowWrap,
      lines: range.getClientRects().length,
      width: element.getBoundingClientRect().width,
    };
  });
  console.log("Encabezado QA:", JSON.stringify(metrics));
  expect(metrics.lines).toBe(1);
  expect(metrics.whiteSpace).toBe("nowrap");
  expect(
    await scroll.evaluate((element) =>
      ["auto", "scroll"].includes(getComputedStyle(element).overflowX),
    ),
  ).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: info.outputPath("overview-1440-light-titulo-corregido.png"),
    animations: "disabled",
  });
  expect(writes).toEqual([]);
});

test("Maestras visual overview cabecera y versiones", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  await login(page, "master_owner");
  const { legendPositionRecheck } = await import("../master-ux-visual-recheck");
  await legendPositionRecheck(
    page,
    info,
    fixture.operational_masters.backs_agrupados.id,
  );
});
test("Maestras visual checklist columnas contenido y scroll", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  const master = fixture.operational_masters.matriz_unica;
  await login(page, "master_owner");
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      /\/api\/v1\/masters/.test(request.url()) &&
      ["POST", "PATCH", "PUT", "DELETE"].includes(request.method())
    )
      writes.push(request.method());
  });
  await page.goto(`/masters/${master.id}/sources/${master.source_id}/view`);
  const main = page.locator("main#content");
  const menu = main.locator(".master-grid-tools summary");
  const picker = main.locator(".master-column-picker");
  await expect(menu).toContainText("Gestionar columnas");
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      const toggle = page.getByRole("button", {
        name: theme === "light" ? "Activar tema claro" : "Activar tema oscuro",
        exact: true,
      });
      if (await toggle.isVisible()) await toggle.click();
      await menu.evaluate((element) =>
        element.scrollIntoView({ block: "center" }),
      );
      await menu.click();
      await expect(picker).toBeVisible();
      await picker.evaluate((element) => {
        element.scrollTop = 0;
      });
      const bounds = (await picker.boundingBox())!;
      await info.attach(`checklist-rect-${width}-${theme}`, {
        body: JSON.stringify({
          viewport: page.viewportSize(),
          picker: bounds,
          summary: await menu.boundingBox(),
        }),
        contentType: "application/json",
      });
      await page.screenshot({
        path: info.outputPath(`checklist-${width}-${theme}-inicio.png`),
        animations: "disabled",
      });
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      expect(bounds.y).toBeGreaterThanOrEqual(76);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(900);
      const metrics = await picker.evaluate((element) => {
        const labels = Array.from(element.querySelectorAll("label"));
        return {
          overflow: element.scrollWidth > element.clientWidth,
          scrollable: element.scrollHeight > element.clientHeight,
          labels: labels.map((label) => {
            const input = label.querySelector("input")!.getBoundingClientRect();
            const text = label.querySelector("span")!;
            return {
              height: label.getBoundingClientRect().height,
              input: input.width,
              text: text.textContent,
              overflow: text.scrollWidth > text.clientWidth,
            };
          }),
        };
      });
      expect(metrics.overflow).toBe(false);
      expect(metrics.scrollable).toBe(true);
      expect(metrics.labels.length).toBeGreaterThan(3);
      for (const label of metrics.labels) {
        expect(label.height).toBeGreaterThanOrEqual(44);
        expect(label.input).toBeGreaterThanOrEqual(18);
        expect(label.input).toBeLessThanOrEqual(20);
        expect(label.text?.trim()).toBeTruthy();
        expect(label.overflow).toBe(false);
      }
      await page.screenshot({
        path: info.outputPath(`checklist-${width}-${theme}-inicio.png`),
        animations: "disabled",
      });
      await picker.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await expect(picker.locator("label").last()).toBeInViewport({ ratio: 1 });
      await page.screenshot({
        path: info.outputPath(`checklist-${width}-${theme}-final.png`),
        animations: "disabled",
      });
      if (width <= 800) {
        await picker
          .getByRole("button", { name: "Cerrar columnas", exact: true })
          .click();
        await expect(picker).not.toBeVisible();
        await expect(menu).toBeFocused();
      } else await menu.click();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    }
  }
  expect(writes).toEqual([]);
});

test("Maestras hoja Excel v2 UI sintetica sin mutaciones reales", async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  await checkExcelV2MockFocus(page, info);
});
