import { expect, type Page, type TestInfo } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { textContrastSample } from "./sensitive";

export async function checkExcelV2VisualFix(
  page: Page,
  info: TestInfo,
  editorUrl: string,
  textFieldId: string,
) {
  const observations: Array<{
    width: number;
    theme: string;
    toolbarRows: number;
    tableHeight: number;
    expandedTableHeight?: number;
    popupHeight: number;
    listHeight: number;
    footerVisible: boolean;
    guard: Array<{
      y: number;
      height: number;
      background: string;
      contrast: number;
    }>;
    reviewReachable: boolean;
    discardReachable: boolean;
    pageContained: boolean;
  }> = [];
  for (const [width, theme] of [
    [1440, "light"],
    [320, "dark"],
  ] as const) {
    const pendingDesktop =
      process.env.INC001_EXCEL_VISUAL_PENDING === "guard-mobile" &&
      width === 1440;
    await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
    await page.goto(editorUrl);
    await expect(page.getByRole("grid")).toBeVisible();
    await expect(page.locator(".master-cell").first()).toBeVisible();
    if ((await page.locator("html").getAttribute("data-theme")) !== theme)
      await page
        .getByRole("button", { name: /^Activar tema (claro|oscuro)$/ })
        .click();
    const sheet = page.locator(".master-sheet"),
      controls = page.getByRole("group", {
        name: "Controles de edición",
        exact: true,
      });
    await controls.scrollIntoViewIfNeeded();
    if (!pendingDesktop)
      await page.screenshot({
        path: info.outputPath(`correccion-hoja-normal-${width}-${theme}.png`),
        animations: "disabled",
      });
    const toolbarRows = await controls.evaluate((el) => {
      const boxes = Array.from(
        el.querySelectorAll(":scope > button, :scope > details > summary"),
      )
        .map((node) => node.getBoundingClientRect())
        .filter((b) => b.width > 0 && b.height > 0);
      const levels: number[] = [];
      for (const b of boxes)
        if (!levels.some((y) => Math.abs(y - b.y) <= 3)) levels.push(b.y);
      return levels.length;
    });
    const visibleTableHeight = () =>
      page.locator(".master-grid-scroll").evaluate((el) => {
        const b = el.getBoundingClientRect();
        return Math.max(
          0,
          Math.min(innerHeight, b.bottom) - Math.max(0, b.top),
        );
      });
    const tableHeight = await visibleTableHeight();
    await page
      .getByRole("button", { name: "Filtrar columna Descripción", exact: true })
      .click();
    const popup = page.getByRole("dialog", {
      name: "Filtro de Descripción",
      exact: true,
    });
    await expect(popup.locator(".master-facet-values li")).toHaveCount(50);
    if (!pendingDesktop)
      await page.screenshot({
        path: info.outputPath(`correccion-filtro-${width}-${theme}.png`),
        animations: "disabled",
      });
    if (!pendingDesktop)
      await popup.screenshot({
        path: info.outputPath(`correccion-filtro-panel-${width}-${theme}.png`),
        animations: "disabled",
      });
    const popupHeight = (await popup.boundingBox())!.height;
    const listHeight = await popup
      .locator(".master-facet-values")
      .evaluate((el) => el.clientHeight);
    const footerVisible = await popup
      .locator(".master-filter-actions")
      .evaluate((el) => {
        const b = el.getBoundingClientRect();
        return b.top >= 0 && b.bottom <= innerHeight;
      });
    await popup.getByRole("button", { name: "Cancelar", exact: true }).click();
    let expandedTableHeight: number | undefined;
    if (width === 320) {
      await page
        .getByRole("button", { name: "Ampliar hoja", exact: true })
        .click();
      await page.screenshot({
        path: info.outputPath("correccion-hoja-ampliada-320-dark.png"),
        animations: "disabled",
      });
      expandedTableHeight = await visibleTableHeight();
      await page
        .getByRole("button", { name: "Salir de hoja ampliada", exact: true })
        .press("Escape");
    }
    const edit = async () => {
      const cell = page
        .locator(`td[data-field-id="${textFieldId}"] .master-cell`)
        .first();
      await cell.scrollIntoViewIfNeeded();
      await cell.press("F2");
      const input = page.getByLabel("Valor de Descripción", { exact: true });
      await input.fill("QA cambio local para revisar controles");
      await input.press("Enter");
    };
    await edit();
    const options = sheet.locator("details.master-sheet-options"),
      summary = options.locator(":scope > summary");
    await summary.click();
    const reviewButton = options.getByRole("button", {
      name: "Revisar cambios",
      exact: true,
    });
    const reviewReachable = await reviewButton.isEnabled();
    await reviewButton.click();
    await expect(sheet.locator(".master-change-review")).toHaveAttribute(
      "open",
      "",
    );
    await page.screenshot({
      path: info.outputPath(
        `correccion-opciones-revisar-${width}-${theme}.png`,
      ),
      animations: "disabled",
    });
    await summary.click();
    const discard = options.getByRole("button", {
      name: "Descartar cambios",
      exact: true,
    });
    const discardReachable = await discard.isEnabled();
    await discard.focus();
    await discard.press("Enter");
    await expect(
      page.getByRole("button", { name: "Guardar cambios", exact: true }),
    ).toBeDisabled();
    if ((await options.getAttribute("open")) !== null) await summary.click();
    await edit();
    await page
      .locator("footer")
      .getByRole("button", { name: "Siguiente", exact: true })
      .click();
    const guard = page.getByRole("dialog", {
      name: "Cambios sin guardar",
      exact: true,
    });
    await expect(guard).toBeVisible();
    const guardButtons = [
      guard.getByRole("button", { name: "Guardar y continuar", exact: true }),
      guard.getByRole("button", { name: "Continuar editando", exact: true }),
      guard.getByRole("button", { name: "Descartar y continuar", exact: true }),
    ];
    await guardButtons[1].focus();
    await guardButtons[1].press("Tab");
    await page.screenshot({
      path: info.outputPath(`correccion-guard-${width}-${theme}.png`),
      animations: "disabled",
    });
    const guardMeasurements = [];
    for (const button of guardButtons) {
      await button.hover();
      const b = (await button.boundingBox())!;
      guardMeasurements.push({
        y: b.y,
        height: b.height,
        background: await button.evaluate(
          (el) => getComputedStyle(el).backgroundColor,
        ),
        contrast: await textContrastSample(button),
      });
    }
    const pageContained = await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    );
    observations.push({
      width,
      theme,
      toolbarRows,
      tableHeight,
      expandedTableHeight,
      popupHeight,
      listHeight,
      footerVisible,
      guard: guardMeasurements,
      reviewReachable,
      discardReachable,
      pageContained,
    });
    await guardButtons[1].click();
    await summary.click();
    await options
      .getByRole("button", { name: "Descartar cambios", exact: true })
      .click();
    if ((await options.getAttribute("open")) !== null) await summary.click();
  }
  writeFileSync(
    info.outputPath("metricas-correccion-visual.json"),
    JSON.stringify(observations, null, 2),
  );
  for (const item of observations) {
    expect
      .soft(item.toolbarRows)
      .toBeLessThanOrEqual(item.width === 1440 ? 1 : 2);
    if (item.width === 320) {
      expect.soft(item.tableHeight).toBeGreaterThanOrEqual(844 * 0.4);
      expect.soft(item.tableHeight).toBeGreaterThanOrEqual(320);
      expect.soft(item.expandedTableHeight!).toBeGreaterThanOrEqual(844 * 0.6);
    }
    expect.soft(item.popupHeight).toBeLessThanOrEqual(620);
    expect.soft(item.listHeight).toBeGreaterThan(100);
    expect.soft(item.footerVisible).toBe(true);
    expect
      .soft(item.guard.every((button) => Math.abs(button.height - 44) <= 1))
      .toBe(true);
    if (item.width === 1440)
      expect
        .soft(
          Math.max(...item.guard.map((b) => b.y)) -
            Math.min(...item.guard.map((b) => b.y)),
        )
        .toBeLessThanOrEqual(1);
    expect.soft(new Set(item.guard.map((b) => b.background)).size).toBe(3);
    expect
      .soft(item.guard.every((button) => button.contrast >= 4.5))
      .toBe(true);
    expect.soft(item.reviewReachable && item.discardReachable).toBe(true);
    expect.soft(item.pageContained).toBe(true);
  }
}
