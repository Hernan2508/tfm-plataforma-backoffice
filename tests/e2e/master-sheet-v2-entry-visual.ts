import { expect, type Page, type TestInfo } from "@playwright/test";
import { writeFileSync } from "node:fs";

export async function checkExcelEntryVisual(
  page: Page,
  info: TestInfo,
  urls: { source: string; editor: string },
  textFieldId: string,
) {
  const observations: Array<{
    mode: string;
    width: number;
    mainScrollTop: number;
    gridVisible: number;
    gridCssHeight: number;
    footerContained: boolean;
    pageContained: boolean;
    saveOneLine?: boolean;
    popupHeight?: number;
    rawLength?: number;
    labelHeight?: number;
    labelLineHeight?: number;
    clamp?: string;
    expandedVisible?: number;
    nextClicked: boolean;
    blockingTag?: string;
  }> = [];
  const path = info.outputPath("metricas-entrada-visual.json");
  for (const [mode, width, theme, url] of [
    ["ver", 320, "dark", urls.source],
    ["editar", 320, "dark", urls.editor],
    ["editar", 1440, "light", urls.editor],
  ] as const) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
    await page.goto(url);
    await expect(page.getByRole("grid")).toBeVisible();
    await expect(page.locator(".master-cell").first()).toBeVisible();
    if ((await page.locator("html").getAttribute("data-theme")) !== theme)
      await page
        .getByRole("button", { name: /^Activar tema (claro|oscuro)$/ })
        .click();
    await page.evaluate(() => document.fonts.ready);
    await page.locator("main#content").evaluate((el) => {
      el.scrollTop = 0;
      window.scrollTo(0, 0);
    });
    await page.screenshot({
      path: info.outputPath(`entrada-${mode}-${width}-${theme}.png`),
      animations: "disabled",
    });
    const measure = () =>
      page.locator(".master-grid-scroll").evaluate((el) => {
        const grid = el.getBoundingClientRect(),
          main = document
            .querySelector("main#content")!
            .getBoundingClientRect(),
          footer = el
            .closest(".master-sheet")!
            .querySelector("footer.master-grid-status")!
            .getBoundingClientRect();
        const top = Math.max(0, main.top),
          bottom = Math.min(innerHeight, main.bottom);
        return {
          gridVisible: Math.max(
            0,
            Math.min(bottom, grid.bottom) - Math.max(top, grid.top),
          ),
          gridCssHeight: grid.height,
          footerContained: footer.top >= top && footer.bottom <= bottom,
        };
      });
    const entry = await measure();
    const observation: (typeof observations)[number] = {
      mode,
      width,
      mainScrollTop: await page
        .locator("main#content")
        .evaluate((el) => el.scrollTop),
      ...entry,
      pageContained: await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      nextClicked: false,
    };
    observations.push(observation);
    writeFileSync(path, JSON.stringify(observations, null, 2));
    if (mode === "editar" && width === 320) {
      observation.saveOneLine = await page
        .getByRole("button", { name: "Guardar cambios", exact: true })
        .locator(".master-action-short")
        .evaluate((el) => {
          const css = getComputedStyle(el),
            line = parseFloat(css.lineHeight) || parseFloat(css.fontSize) * 1.4;
          return (
            el.getBoundingClientRect().height <= line + 1 &&
            el.scrollWidth <= el.clientWidth
          );
        });
      await page
        .getByRole("button", { name: "Ampliar hoja", exact: true })
        .click();
      await page.screenshot({
        path: info.outputPath("entrada-editar-ampliada-320-dark.png"),
        animations: "disabled",
      });
      observation.expandedVisible = (await measure()).gridVisible;
      await page
        .getByRole("button", { name: "Salir de hoja ampliada", exact: true })
        .press("Escape");
    }
    if (mode === "editar") {
      await page
        .getByRole("button", {
          name: "Filtrar columna Descripción",
          exact: true,
        })
        .click();
      const popup = page.getByRole("dialog", {
        name: "Filtro de Descripción",
        exact: true,
      });
      await expect(popup.locator(".master-facet-values li")).toHaveCount(50);
      await page.screenshot({
        path: info.outputPath(`entrada-filtro-${width}-${theme}.png`),
        animations: "disabled",
      });
      const labels = popup.locator(".master-facet-value");
      const index = await labels.evaluateAll((nodes) =>
        nodes.findIndex((node) => (node.textContent ?? "").length === 32000),
      );
      observation.popupHeight = (await popup.boundingBox())!.height;
      if (index >= 0) {
        const longLabel = labels.nth(index);
        await longLabel.scrollIntoViewIfNeeded();
        await popup.screenshot({
          path: info.outputPath(
            `entrada-filtro-etiqueta-larga-${width}-${theme}.png`,
          ),
          animations: "disabled",
        });
        const data = await longLabel.evaluate((el) => {
          const css = getComputedStyle(el);
          return {
            rawLength: el.textContent!.length,
            labelHeight: el.getBoundingClientRect().height,
            labelLineHeight:
              parseFloat(css.lineHeight) || parseFloat(css.fontSize) * 1.4,
            clamp: css.getPropertyValue("-webkit-line-clamp"),
          };
        });
        Object.assign(observation, data);
      }
      await popup
        .getByRole("button", { name: "Cancelar", exact: true })
        .click();
      // Explicitly open and close both intentional floating panels before pagination.
      await page.locator(".master-document-options > summary").click();
      await page.screenshot({
        path: info.outputPath(`entrada-panel-documento-${width}-${theme}.png`),
        animations: "disabled",
      });
      await page
        .getByRole("button", {
          name: "Cerrar documento y operaciones",
          exact: true,
        })
        .click();
      await page.locator(".master-sheet-options > summary").click();
      await page.screenshot({
        path: info.outputPath(`entrada-panel-opciones-${width}-${theme}.png`),
        animations: "disabled",
      });
      await page
        .getByRole("button", { name: "Cerrar opciones de hoja", exact: true })
        .click();
    }
    const next = page
      .locator("footer.master-grid-status")
      .getByRole("button", { name: "Siguiente", exact: true });
    try {
      await next.click({ timeout: 2000 });
      await expect(page.locator("footer.master-grid-status")).toContainText(
        "Página 2",
      );
      observation.nextClicked = true;
    } catch {
      observation.blockingTag = await next.evaluate((el) => {
        const b = el.getBoundingClientRect(),
          target = document.elementFromPoint(
            b.x + b.width / 2,
            b.y + b.height / 2,
          );
        return target
          ? `${target.tagName}.${target.className}`
          : "outside-viewport";
      });
      await page.screenshot({
        path: info.outputPath(
          `entrada-bloqueo-siguiente-${mode}-${width}-${theme}.png`,
        ),
        animations: "disabled",
      });
    }
    writeFileSync(path, JSON.stringify(observations, null, 2));
    if (mode === "editar" && width === 320 && observation.nextClicked) {
      const cell = page
        .locator(`td[data-field-id="${textFieldId}"] .master-cell`)
        .first();
      await cell.press("F2");
      await page
        .getByLabel("Valor de Descripción", { exact: true })
        .fill("QA control visual local");
      await page
        .getByLabel("Valor de Descripción", { exact: true })
        .press("Enter");
      await next.click();
      const guard = page.getByRole("dialog", {
        name: "Cambios sin guardar",
        exact: true,
      });
      await expect(guard).toBeVisible();
      await page.screenshot({
        path: info.outputPath("entrada-guard-320-dark.png"),
        animations: "disabled",
      });
      await guard
        .getByRole("button", { name: "Continuar editando", exact: true })
        .click();
      await page.locator(".master-sheet-options > summary").click();
      await page
        .getByRole("button", { name: "Descartar cambios", exact: true })
        .click();
      await page
        .getByRole("button", { name: "Cerrar opciones de hoja", exact: true })
        .click();
    }
  }
  for (const item of observations) {
    expect.soft(item.mainScrollTop).toBe(0);
    expect.soft(item.footerContained).toBe(true);
    expect.soft(item.nextClicked).toBe(true);
    expect.soft(item.pageContained).toBe(true);
    if (item.width === 320) {
      expect.soft(item.gridVisible).toBeGreaterThanOrEqual(844 * 0.4);
      expect.soft(item.gridVisible).toBeGreaterThanOrEqual(320);
    }
    if (item.mode === "editar") {
      expect.soft(item.popupHeight!).toBeLessThanOrEqual(620);
      expect.soft(item.rawLength).toBe(32000);
      expect.soft(item.clamp).toBe("2");
      expect
        .soft(item.labelHeight!)
        .toBeLessThanOrEqual(item.labelLineHeight! * 2 + 1);
      if (item.width === 320) {
        expect.soft(item.saveOneLine).toBe(true);
        expect.soft(item.expandedVisible!).toBeGreaterThanOrEqual(844 * 0.6);
      }
    }
  }
}

export async function checkExcelMobileFinal(
  page: Page,
  info: TestInfo,
  urls: { source: string; editor: string },
) {
  const observations: Array<{
    mode: string;
    scrollTop: number;
    gridVisible: number;
    footerContained: boolean;
    controls: Array<{ height: number; y: number }>;
    saveOneLine?: boolean;
    optionsAccessible: boolean;
    nextClicked: boolean;
    pageContained: boolean;
  }> = [];
  for (const [mode, url] of [
    ["ver", urls.source],
    ["editar", urls.editor],
  ] as const) {
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto(url);
    await expect(page.getByRole("grid")).toBeVisible();
    await expect(page.locator(".master-cell").first()).toBeVisible();
    if ((await page.locator("html").getAttribute("data-theme")) !== "dark")
      await page
        .getByRole("button", { name: "Activar tema oscuro", exact: true })
        .click();
    await page.evaluate(() => document.fonts.ready);
    await page.locator("main#content").evaluate((el) => {
      el.scrollTop = 0;
      window.scrollTo(0, 0);
    });
    await page.screenshot({
      path: info.outputPath(`movil-final-${mode}-320x844.png`),
      animations: "disabled",
    });
    const data = await page.locator(".master-grid-scroll").evaluate((el) => {
      const main = document.querySelector("main#content")!,
        m = main.getBoundingClientRect(),
        b = el.getBoundingClientRect(),
        footer = el
          .closest(".master-sheet")!
          .querySelector("footer.master-grid-status")!
          .getBoundingClientRect();
      const top = Math.max(0, m.top),
        bottom = Math.min(innerHeight, m.bottom);
      return {
        scrollTop: main.scrollTop,
        gridVisible: Math.max(
          0,
          Math.min(bottom, b.bottom) - Math.max(top, b.top),
        ),
        footerContained: footer.top >= top && footer.bottom <= bottom,
      };
    });
    const controls = await page
      .locator(".master-sheet-edit-controls")
      .evaluate((el) =>
        Array.from(
          el.querySelectorAll(":scope > button, :scope > details > summary"),
        )
          .map((node) => {
            const b = node.getBoundingClientRect();
            return { height: b.height, y: b.y };
          })
          .filter((b) => b.height > 0),
      );
    let saveOneLine: boolean | undefined;
    if (mode === "editar")
      saveOneLine = await page
        .getByRole("button", { name: "Guardar cambios", exact: true })
        .locator(".master-action-short")
        .evaluate((el) => {
          const css = getComputedStyle(el);
          return (
            el.getBoundingClientRect().height <=
              (parseFloat(css.lineHeight) || parseFloat(css.fontSize) * 1.4) +
                1 && el.scrollWidth <= el.clientWidth
          );
        });
    const options = page.locator(".master-sheet-options > summary");
    await options.focus();
    await options.press("Enter");
    const close = page.getByRole("button", {
      name: "Cerrar opciones de hoja",
      exact: true,
    });
    const optionsAccessible = await close.isVisible();
    await page.screenshot({
      path: info.outputPath(`movil-final-opciones-${mode}-320x844.png`),
      animations: "disabled",
    });
    await close.click();
    const next = page
      .locator("footer.master-grid-status")
      .getByRole("button", { name: "Siguiente", exact: true });
    let nextClicked = false;
    try {
      await next.click({ timeout: 2000 });
      await expect(page.locator("footer.master-grid-status")).toContainText(
        "Página 2",
      );
      nextClicked = true;
    } catch {
      await page.screenshot({
        path: info.outputPath(`movil-final-bloqueo-${mode}.png`),
        animations: "disabled",
      });
    }
    observations.push({
      mode,
      ...data,
      controls,
      saveOneLine,
      optionsAccessible,
      nextClicked,
      pageContained: await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    });
    writeFileSync(
      info.outputPath("metricas-movil-final.json"),
      JSON.stringify(observations, null, 2),
    );
  }
  for (const item of observations) {
    expect.soft(item.scrollTop).toBe(0);
    expect.soft(item.gridVisible).toBeGreaterThanOrEqual(337.6);
    expect.soft(item.footerContained).toBe(true);
    expect
      .soft(
        item.controls.every((control) => Math.abs(control.height - 44) <= 1),
      )
      .toBe(true);
    if (item.mode === "editar") {
      expect
        .soft(
          Math.max(...item.controls.map((b) => b.y)) -
            Math.min(...item.controls.map((b) => b.y)),
        )
        .toBeLessThanOrEqual(1);
      expect.soft(item.saveOneLine).toBe(true);
    }
    expect.soft(item.optionsAccessible).toBe(true);
    expect.soft(item.nextClicked).toBe(true);
    expect.soft(item.pageContained).toBe(true);
  }
}

export async function checkMasterWorkspaceBar(
  page: Page,
  info: TestInfo,
  urls: { source: string; editor: string },
) {
  const observations: Array<{
    mode: string;
    width: number;
    firstHeight: number;
    secondHeight: number;
    gap: number;
    yDelta: number;
    gridVisible: number;
    footerContained: boolean;
    focusAfterEscape: boolean;
    focusAfterClose: boolean;
    pageContained: boolean;
  }> = [];
  for (const [mode, url] of [
    ["ver", urls.source],
    ["editar", urls.editor],
  ] as const)
    for (const [width, theme] of [
      [1440, "light"],
      [320, "dark"],
    ] as const) {
      await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
      await page.goto(url);
      await expect(page.getByRole("grid")).toBeVisible();
      await expect(page.locator(".master-cell").first()).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== theme)
        await page
          .getByRole("button", { name: /^Activar tema (claro|oscuro)$/ })
          .click();
      await page.evaluate(() => document.fonts.ready);
      await page.locator("main#content").evaluate((el) => {
        el.scrollTop = 0;
        window.scrollTo(0, 0);
      });
      const bar = page.locator(".master-workspace-bar"),
        disclosure = bar.locator(".master-document-options > summary");
      await page.screenshot({
        path: info.outputPath(
          `barra-maestra-${mode}-${width}-${theme}-cerrada.png`,
        ),
        animations: "disabled",
      });
      const measurements = await bar.evaluate((el) => {
        const first = el
            .querySelector(".master-back-link")!
            .getBoundingClientRect(),
          second = el.querySelector("summary")!.getBoundingClientRect();
        return {
          firstHeight: first.height,
          secondHeight: second.height,
          gap: second.left - first.right,
          yDelta: Math.abs(first.top - second.top),
        };
      });
      const space = await page.locator(".master-grid-scroll").evaluate((el) => {
        const main = document
            .querySelector("main#content")!
            .getBoundingClientRect(),
          grid = el.getBoundingClientRect(),
          footer = el
            .closest(".master-sheet")!
            .querySelector("footer.master-grid-status")!
            .getBoundingClientRect();
        const top = Math.max(0, main.top),
          bottom = Math.min(innerHeight, main.bottom);
        return {
          gridVisible: Math.max(
            0,
            Math.min(bottom, grid.bottom) - Math.max(top, grid.top),
          ),
          footerContained: footer.top >= top && footer.bottom <= bottom,
        };
      });
      await disclosure.focus();
      await disclosure.press("Enter");
      await expect(
        page.getByRole("button", {
          name: "Cerrar documento y operaciones",
          exact: true,
        }),
      ).toBeVisible();
      await page.screenshot({
        path: info.outputPath(
          `barra-maestra-${mode}-${width}-${theme}-abierta.png`,
        ),
        animations: "disabled",
      });
      await disclosure.press("Escape");
      const focusAfterEscape = await disclosure.evaluate(
        (el) => document.activeElement === el && !el.closest("details")!.open,
      );
      await disclosure.click();
      await page
        .getByRole("button", {
          name: "Cerrar documento y operaciones",
          exact: true,
        })
        .click();
      const focusAfterClose = await disclosure.evaluate(
        (el) => document.activeElement === el && !el.closest("details")!.open,
      );
      observations.push({
        mode,
        width,
        ...measurements,
        ...space,
        focusAfterEscape,
        focusAfterClose,
        pageContained: await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      });
      writeFileSync(
        info.outputPath("metricas-barra-maestra.json"),
        JSON.stringify(observations, null, 2),
      );
    }
  for (const item of observations) {
    expect.soft(Math.abs(item.firstHeight - 44)).toBeLessThanOrEqual(1);
    expect.soft(Math.abs(item.secondHeight - 44)).toBeLessThanOrEqual(1);
    expect.soft(Math.abs(item.gap - 12)).toBeLessThanOrEqual(1);
    expect.soft(item.yDelta).toBeLessThanOrEqual(1);
    expect.soft(item.focusAfterEscape && item.focusAfterClose).toBe(true);
    expect.soft(item.pageContained).toBe(true);
    expect.soft(item.footerContained).toBe(true);
    if (item.width === 320)
      expect
        .soft(item.gridVisible)
        .toBeGreaterThanOrEqual(
          (item.mode === "ver" ? 376.4375 : 358.4375) - 1,
        );
  }
}
