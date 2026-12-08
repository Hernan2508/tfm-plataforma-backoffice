import { expect, type Page, type TestInfo } from "@playwright/test";

export async function checkComparison(
  page: Page,
  info: TestInfo,
  master: {
    id: string;
    comparison: { before_id: string; after_id: string; after_revision: number };
  },
) {
  await page.goto(`/masters/${master.id}`);
  await page
    .getByRole("button", { name: "Comparar versiones", exact: true })
    .click();
  const modal = page.getByRole("dialog", {
    name: "Comparar versiones",
    exact: true,
  });
  await modal
    .getByLabel("Antes", { exact: true })
    .selectOption(`version:${master.comparison.before_id}`);
  await modal
    .getByLabel("Después", { exact: true })
    .selectOption(`draft:${master.comparison.after_id}`);
  const result = (pageNumber: string, size: string, change = "all") =>
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname === `/api/v1/masters/${master.id}/comparison` &&
        url.searchParams.get("page") === pageNumber &&
        url.searchParams.get("page_size") === size &&
        url.searchParams.get("change") === change
      );
    });
  const initial = result("1", "25");
  await modal
    .getByRole("button", { name: "Comparar documentos", exact: true })
    .click();
  const first = await initial;
  expect(first.status()).toBe(200);
  expect(first.request().url()).toContain(
    `after_revision=${master.comparison.after_revision}`,
  );
  expect((await first.json()).summary).toEqual({
    added: 1,
    modified: 1,
    removed: 1,
    unchanged: 1,
  });
  await expect(modal.locator(".master-comparison-table")).toContainText(
    "antes sintético",
  );
  await expect(modal.locator(".master-comparison-table")).toContainText(
    "después sintético",
  );
  const small = result("1", "1");
  await modal
    .getByLabel("Filas por página de comparación", { exact: true })
    .selectOption("1");
  expect((await small).status()).toBe(200);
  const next = result("2", "1");
  await modal.getByRole("button", { name: "Siguiente", exact: true }).click();
  expect((await next).status()).toBe(200);
  const modified = result("1", "1", "modified");
  await modal
    .getByLabel("Tipo de diferencia", { exact: true })
    .selectOption("modified");
  const filtered = await modified;
  expect(filtered.status()).toBe(200);
  expect((await filtered.json()).count).toBe(1);
  await expect(modal.locator(".master-comparison-table")).toContainText(
    "QA comparación cambia",
  );
  await expect(modal.locator(".master-comparison-summary")).toContainText(
    "Sin cambios",
  );
  await expect(modal.locator(".master-comparison-table")).toContainText(
    "Modificada",
  );
  const theme = await page.locator("html").getAttribute("data-theme");
  await modal.locator(".master-comparison-summary").scrollIntoViewIfNeeded();
  await page.screenshot({
    path: info.outputPath(`comparador-${theme}.png`),
    animations: "disabled",
  });
  const comparisonRow = modal
    .locator(".master-comparison-table tbody tr")
    .first();
  for (const [name, cell] of [
    ["clave", comparisonRow.locator("td").first()],
    ["antes-despues", comparisonRow.locator("td").last()],
  ] as const) {
    await cell.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: info.outputPath(`comparador-${theme}-${name}.png`),
      animations: "disabled",
    });
  }
  await modal.getByRole("button", { name: "Cerrar", exact: true }).click();
}

export async function checkImportSteps(page: Page, previewId: string) {
  const guide = page.locator(".master-import-guide");
  await expect(
    guide.getByRole("heading", { name: "Importación guiada", exact: true }),
  ).toBeVisible();
  const before = await page.locator(".master-grid tbody tr").count();
  const navigation = guide.getByRole("navigation", {
    name: "Pasos de importación",
    exact: true,
  });
  await navigation
    .getByRole("button", { name: "1. Archivo · recibido", exact: true })
    .click();
  await expect(
    guide.getByRole("heading", { name: "Archivo recibido", exact: true }),
  ).toBeVisible();
  await guide
    .getByRole("button", { name: "Ir a incidencias", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/imports/${previewId}$`));
  await expect(page.locator(".master-grid tbody tr")).toHaveCount(before);
  await expect(
    navigation.getByRole("button", { name: "3. Confirmar", exact: true }),
  ).toBeDisabled();
}
