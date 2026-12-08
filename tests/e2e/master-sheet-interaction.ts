import { expect, type Locator, type Page } from "@playwright/test";

export async function checkVisibleColumns(
  page: Page,
  capture?: () => Promise<void>,
) {
  const main = page.locator("main#content");
  const menu = main
    .locator(".master-grid-tools summary")
    .filter({ hasText: /^Gestionar columnas/ });
  await menu.click();
  const picker = main.locator(".master-column-picker");
  const note = picker.getByRole("checkbox", { name: "Nota_QA", exact: true });
  await expect(note).toBeChecked();
  await capture?.();
  await note.uncheck();
  await expect(main.getByRole("columnheader", { name: /Nota_QA/ })).toHaveCount(
    0,
  );
  await expect(
    main.getByRole("button", { name: /^Nota_QA, fila / }),
  ).toHaveCount(0);
  await note.check();
  await expect(main.getByRole("columnheader", { name: /Nota_QA/ })).toHaveCount(
    1,
  );
  await menu.click();
}

export async function checkReadOnlyCell(page: Page) {
  const main = page.locator("main#content");
  const cell = main.getByRole("button", { name: /^Back_Office_BA, fila 1:/ });
  await cell.click();
  await expect(cell).toBeFocused();
  await cell.press("Q");
  await cell.press("F2");
  await cell.press("Enter");
  await expect(main.locator(".master-cell-input")).toHaveCount(0);
  await expect(
    main.getByRole("button", { name: "Guardar cambios", exact: true }),
  ).toHaveCount(0);
}

export async function checkSheetKeyboard(
  page: Page,
  original: string,
  capture?: () => Promise<void>,
) {
  const main = page.locator("main#content");
  const first = main.getByRole("button", { name: /^Back_Office_BA, fila 1:/ });
  const protectedCell = main.getByRole("button", { name: /^Periodo, fila 1:/ });
  const second = main.getByRole("button", { name: /^Back_Office_BA, fila 2:/ });
  const input = main.getByLabel("Valor de Back_Office_BA", { exact: true });
  const save = main.getByRole("button", {
    name: "Guardar cambios",
    exact: true,
  });
  await first.click();
  await expect(first).toBeFocused();
  await expect(main.locator(".master-cell-input")).toHaveCount(0);
  await capture?.();
  await first.press("ArrowRight");
  await expect(protectedCell).toBeFocused();
  for (const key of ["Q", "F2", "Enter"]) await protectedCell.press(key);
  await expect(main.locator(".master-cell-input")).toHaveCount(0);
  await protectedCell.press("ArrowLeft");
  await expect(first).toBeFocused();
  await first.press("ArrowDown");
  await expect(second).toBeFocused();
  await second.press("ArrowUp");
  await expect(first).toBeFocused();
  await first.press("Q");
  await expect(input).toHaveValue("Q");
  await input.press("Escape");
  await expect(save).toBeDisabled();
  for (const key of ["F2", "Enter"]) {
    await first.press(key);
    await expect(input).toHaveValue(original);
    await input.fill("QA edición local cancelada");
    await input.press("Escape");
    await expect(save).toBeDisabled();
  }
  await expect(first).toHaveAttribute(
    "aria-label",
    `Back_Office_BA, fila 1: ${original}`,
  );
}

// These checks require the enclosing focal to intercept every data mutation first.
export async function checkUndoHistoryStopsAtCleanPage(
  page: Page,
  options: {
    editSyntheticCell: () => Promise<void>;
    nextPage: () => Promise<void>;
    assertNextPageReady: () => Promise<void>;
  },
) {
  await options.editSyntheticCell();
  const undo = page.getByRole("button", { name: "Deshacer", exact: true });
  const redo = page.getByRole("button", { name: "Rehacer", exact: true });
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect(
    page.getByRole("button", { name: "Guardar cambios", exact: true }),
  ).toBeDisabled();
  await expect(redo).toBeEnabled();
  await options.nextPage();
  await options.assertNextPageReady();
  await expect(redo).toBeDisabled();
  await expect(undo).toBeDisabled();
}

export async function checkGuardedMockSaveContinuation(
  page: Page,
  options: {
    editSyntheticCell: () => Promise<void>;
    nextPage: () => Promise<void>;
    assertBufferedValue: () => Promise<void>;
    batchAttemptCount: () => number;
    lastRowsRevision: () => number | undefined;
    returnedRevision: number;
    captureGuard?: (guard: Locator) => Promise<void>;
  },
) {
  await options.editSyntheticCell();
  await options.nextPage();
  const guard = page.getByRole("dialog", {
    name: "Cambios sin guardar",
    exact: true,
  });
  await expect(guard).toBeVisible();
  await options.captureGuard?.(guard);
  const before = options.batchAttemptCount();
  // The surrounding mock rejects this first attempt; no backend batch is sent.
  await guard
    .getByRole("button", { name: "Guardar y continuar", exact: true })
    .click();
  await expect(guard.getByRole("alert")).toContainText(
    "Los cambios permanecen en la hoja",
  );
  expect(options.batchAttemptCount()).toBe(before + 1);
  await guard
    .getByRole("button", { name: "Continuar editando", exact: true })
    .click();
  await options.assertBufferedValue();
  await options.nextPage();
  await expect(guard).toBeVisible();
  const beforeSuccessfulClick = options.batchAttemptCount();
  await guard
    .getByRole("button", { name: "Guardar y continuar", exact: true })
    .click();
  await expect(guard).toHaveCount(0);
  await expect.poll(options.batchAttemptCount).toBe(beforeSuccessfulClick + 1);
  await expect.poll(options.lastRowsRevision).toBe(options.returnedRevision);
}

export async function checkFacetPagesAndCancel(
  page: Page,
  options: {
    fieldLabel: string;
    rowsQueryCount: () => number;
    capture?: (panel: Locator) => Promise<void>;
  },
) {
  const trigger = page.getByRole("button", {
    name: `Filtrar columna ${options.fieldLabel}`,
    exact: true,
  });
  const before = options.rowsQueryCount();
  await trigger.click();
  const panel = page.locator(".master-value-filter");
  await expect(panel.locator(".master-facet-values li")).toHaveCount(50);
  await options.capture?.(panel);
  const first = panel
    .locator(".master-facet-values input[type=checkbox]")
    .first();
  await first.uncheck();
  await panel
    .getByRole("button", { name: "Cargar más valores", exact: true })
    .click();
  await expect(panel.locator(".master-facet-values li")).toHaveCount(100);
  await expect(first).not.toBeChecked();
  await panel.getByRole("button", { name: "Cancelar", exact: true }).click();
  expect(options.rowsQueryCount()).toBe(before);
  await expect(trigger).toBeFocused();
  await trigger.press("Enter");
  await expect(panel.locator(".master-facet-values li")).toHaveCount(50);
  await expect(first).toBeChecked();
  await panel.getByRole("button", { name: "Cancelar", exact: true }).click();
}
