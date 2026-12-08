import { expect, type Locator, type Page } from "@playwright/test";

export async function checkCollapsedFilterFocus(page: Page, label: string) {
  const panel = page
    .locator(".presentation-filters")
    .filter({ has: page.locator("summary").filter({ hasText: label }) });
  const summary = panel.locator("summary");
  if ((await panel.getAttribute("open")) !== null) await summary.click();
  await expect(panel.locator(":scope > div")).toBeHidden();
  await summary.focus();
  for (let step = 0; step < 8; step++) {
    await page.keyboard.press("Tab");
    expect(
      await panel.evaluate(
        (element) =>
          element
            .querySelector(":scope > div")
            ?.contains(document.activeElement) ?? false,
      ),
    ).toBe(false);
  }
  await summary.click();
  await expect(panel.locator(":scope > div")).toBeVisible();
}

export async function checkDiagnosticIdentity(
  page: Page,
  target: {
    rowId: string;
    fieldId: string;
    rowNumber: number;
    bufferValue: string;
  },
) {
  const sheet = page.locator(".master-sheet");
  const diagnostics = sheet.locator(".master-loaded-diagnostics");
  await diagnostics.locator("summary").click();
  await expect(diagnostics).toContainText("última revisión del servidor");
  await diagnostics
    .getByRole("button", {
      name: `Localizar fila ${target.rowNumber}`,
      exact: true,
    })
    .first()
    .click();
  const selected = sheet.locator(
    `td[data-row-id="${target.rowId}"][data-field-id="${target.fieldId}"]`,
  );
  await expect(selected).toHaveAttribute("aria-selected", "true");
  await expect(selected.locator(".master-cell")).toBeFocused();
  await expect(sheet).toContainText(target.bufferValue);
  await expect(
    sheet.getByRole("button", { name: "Guardar cambios", exact: true }),
  ).toBeEnabled();
  await expect(diagnostics.getByRole("status")).toContainText(
    "cambios pendientes se conservan",
  );
}

export async function checkTableResize(
  page: Page,
  table: Locator,
  label: string,
) {
  const resize = table.getByRole("separator", {
    name: `Ancho de ${label}`,
    exact: true,
  });
  const rows = await table.locator("tbody tr").count();
  const initial = Number(await resize.getAttribute("aria-valuenow"));
  const minimum = Number(await resize.getAttribute("aria-valuemin"));
  const maximum = Number(await resize.getAttribute("aria-valuemax"));
  await resize.press("Home");
  await expect(resize).toHaveAttribute("aria-valuenow", String(minimum));
  await checkActionGeometry(page, table);
  await resize.press("End");
  await expect(resize).toHaveAttribute("aria-valuenow", String(maximum));
  await checkActionGeometry(page, table);
  await resize.press("Home");
  for (let width = minimum; width < initial; width += 16)
    await resize.press("ArrowRight");
  const baseline = Number(await resize.getAttribute("aria-valuenow"));
  await resize.press("ArrowRight");
  await expect(resize).toHaveAttribute("aria-valuenow", String(baseline + 16));
  await resize.scrollIntoViewIfNeeded();
  const box = (await resize.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 32, box.y + box.height / 2);
  await page.mouse.up();
  await expect(resize).toHaveAttribute("aria-valuenow", String(baseline + 48));
  await expect(table.locator("tbody tr")).toHaveCount(rows);
  await resize.press("ArrowLeft");
  await resize.press("ArrowLeft");
  await resize.press("ArrowLeft");
  await expect(resize).toHaveAttribute("aria-valuenow", String(baseline));
}

export async function checkActionGeometry(page: Page, table: Locator) {
  const rows = await table.locator("tbody tr").evaluateAll((elements) =>
    elements.map((row) => {
      const buttons = Array.from(
        row.querySelectorAll<HTMLElement>(".table-icon-action"),
      );
      return buttons.map((button) => {
        const rect = button.getBoundingClientRect();
        const cell = button.closest("td")!.getBoundingClientRect();
        return {
          x: rect.x,
          y: rect.y,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
          contained:
            rect.left >= cell.left &&
            rect.right <= cell.right &&
            rect.top >= cell.top &&
            rect.bottom <= cell.bottom,
        };
      });
    }),
  );
  for (const buttons of rows) {
    for (const button of buttons) {
      expect(button.contained).toBe(true);
      if (page.viewportSize()!.width === 320) {
        expect(button.width).toBeGreaterThanOrEqual(44);
        expect(button.height).toBeGreaterThanOrEqual(44);
      }
    }
    for (let i = 0; i < buttons.length; i++)
      for (let j = i + 1; j < buttons.length; j++) {
        const a = buttons[i],
          b = buttons[j];
        expect(
          Math.max(0, Math.min(a.right, b.right) - Math.max(a.x, b.x)) *
            Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y)),
        ).toBe(0);
      }
  }
}

export async function checkVisiblePresentationColumn(
  page: Page,
  table: Locator,
  label: string,
) {
  const picker = page.locator(".presentation-column-picker");
  await picker.locator("summary").click();
  const choice = picker.getByRole("checkbox", { name: label, exact: true });
  await expect(choice).toBeEnabled();
  await choice.uncheck();
  await expect(
    table.getByRole("columnheader", { name: label, exact: true }),
  ).toHaveCount(0);
  await choice.check();
  await expect(
    table.getByRole("columnheader", { name: label, exact: true }),
  ).toBeVisible();
  await picker.locator("summary").click();
}

export async function checkSavedSearchLimitAndRestore(
  page: Page,
  setDifferentCriteria: () => Promise<void>,
  assertRestored: () => Promise<void>,
) {
  const panel = page.locator(".saved-searches");
  await panel.locator("summary").click();
  const name = panel.getByLabel("Nombre de búsqueda", { exact: true });
  for (let index = 1; index <= 5; index++) {
    await name.fill(`QA búsqueda ${index}`);
    await panel
      .getByRole("button", { name: "Guardar búsqueda", exact: true })
      .click();
    await expect(panel.locator("summary")).toContainText(`${index}/5`);
  }
  await name.fill("QA sexta no guardada");
  await expect(
    panel.getByRole("button", { name: "Guardar búsqueda", exact: true }),
  ).toBeDisabled();
  await panel.locator("summary").click();
  await setDifferentCriteria();
  await panel.locator("summary").click();
  await panel
    .getByRole("button", { name: "Recuperar QA búsqueda 1", exact: true })
    .click();
  await assertRestored();
  for (let index = 1; index <= 5; index++)
    await panel
      .getByRole("button", { name: `Borrar QA búsqueda ${index}`, exact: true })
      .click();
  await expect(panel.locator("summary")).toContainText("0/5");
  await panel.locator("summary").click();
}
