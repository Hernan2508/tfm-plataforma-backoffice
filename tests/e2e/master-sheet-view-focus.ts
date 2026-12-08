import { expect, type Page } from "@playwright/test";

// Call on a real synthetic sheet before starting the combined buffer/save scenario.
export async function checkSheetViewControls(
  page: Page,
  identity: { userId: string; masterId: string; schemaId: string },
) {
  const main = page.locator("main#content");
  const sheet = main.locator(".master-sheet");
  const expand = main.getByRole("button", {
    name: "Ampliar hoja",
    exact: true,
  });
  await expand.click();
  await expect(sheet).toHaveClass(/is-expanded/);
  await page
    .getByRole("button", { name: "Salir de hoja ampliada", exact: true })
    .press("Escape");
  await expect(sheet).not.toHaveClass(/is-expanded/);
  await expect(expand).toBeFocused();

  const density = main.getByRole("combobox", { name: "Densidad", exact: true });
  await density.selectOption("compact");
  await expect(sheet).toHaveClass(/is-compact/);
  const resize = sheet.getByRole("separator", {
    name: "Ancho de Back_Office_BA",
    exact: true,
  });
  const initial = Number(await resize.getAttribute("aria-valuenow"));
  await resize.press("ArrowRight");
  await expect(resize).toHaveAttribute("aria-valuenow", String(initial + 16));

  const order = main.getByText("Orden y columnas fijas", { exact: true });
  await order.click();
  const pin = main.getByRole("checkbox", {
    name: "Fijar Back_Office_BA",
    exact: true,
  });
  await pin.check();
  await order.click();
  const views = main.locator(".master-saved-views");
  await views.locator("summary").click();
  await views
    .getByLabel("Nombre de la vista", { exact: true })
    .fill("QA diseño compacto");
  await views
    .getByRole("button", { name: "Guardar vista", exact: true })
    .click();
  await expect(views.getByRole("status")).toContainText(
    "en este navegador para tu cuenta",
  );
  const key = `masters.sheet.v1:${identity.userId}:${identity.masterId}:${identity.schemaId}`;
  const stored = await page.evaluate(
    (storageKey) => JSON.parse(localStorage.getItem(storageKey) ?? "null"),
    key,
  );
  expect(stored).not.toBeNull();
  expect(Object.keys(stored).sort()).toEqual(["signature", "views"]);
  expect(Object.keys(stored.views[0]).sort()).toEqual([
    "filters",
    "layout",
    "name",
  ]);
  expect(Object.keys(stored.views[0].layout).sort()).toEqual([
    "density",
    "hidden",
    "order",
    "pinned",
    "widths",
  ]);
  expect(stored.views[0].layout.density).toBe("compact");
  expect(Object.values(stored.views[0].filters)).toContain("QA comparación");
  await main
    .getByRole("button", { name: "Limpiar todos los filtros", exact: true })
    .click();
  await density.selectOption("comfortable");
  await views
    .getByRole("button", {
      name: "Aplicar vista QA diseño compacto",
      exact: true,
    })
    .click();
  await expect(density).toHaveValue("compact");
  await expect(main.locator(".master-active-filters")).toContainText(
    "QA comparación",
  );
  await expect(resize).toHaveAttribute("aria-valuenow", String(initial + 16));
  await views.locator("summary").click();
  await density.selectOption("comfortable");
  await resize.press("ArrowLeft");
}

export async function checkPendingReview(
  page: Page,
  before: string,
  after: string,
) {
  const main = page.locator("main#content");
  const review = main.locator(".master-change-review");
  await review.locator("summary").click();
  const changed = review
    .getByRole("row")
    .filter({ hasText: "Modificar celda" })
    .filter({ hasText: after });
  await expect(changed).toContainText(before);
  await expect(changed).toContainText(after);
  await expect(
    main.locator(".master-active-filters button").first(),
  ).toBeVisible();
  for (const chip of await main.locator(".master-active-filters button").all())
    await expect(chip).toBeDisabled();
  await main.getByRole("button", { name: "Ampliar hoja", exact: true }).click();
  await page
    .getByRole("button", { name: "Salir de hoja ampliada", exact: true })
    .press("Escape");
  await expect(review).toContainText(after);
  await expect(
    main.getByRole("button", { name: "Guardar cambios", exact: true }),
  ).toBeEnabled();
}

export async function checkUnknownSave(page: Page, draftPath: string) {
  const batchPath = `/api/v1${draftPath}/rows/batch`;
  let original: unknown;
  let committedRevision = -1;
  const lostReceipt = async (route: import("@playwright/test").Route) => {
    original = route.request().postDataJSON();
    const committed = await route.fetch();
    expect(committed.status()).toBe(200);
    committedRevision = (await committed.json()).revision;
    await route.fulfill({
      status: 503,
      json: {
        code: "service_unavailable",
        message: "QA respuesta perdida después de guardar",
      },
    });
  };
  await page.route((url) => url.pathname === batchPath, lostReceipt, {
    times: 1,
  });
  await page
    .getByRole("button", { name: "Guardar cambios", exact: true })
    .click();
  const retry = page.getByRole("button", {
    name: "Reintentar guardado",
    exact: true,
  });
  await expect(retry).toBeEnabled();
  await expect(page.locator(".master-change-review")).toContainText(
    "QA buffer ampliado conservado",
  );
  const replay = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === batchPath &&
      response.request().method() === "POST",
  );
  await retry.click();
  const receipt = await replay;
  expect(receipt.status()).toBe(200);
  expect(receipt.request().postDataJSON()).toEqual(original);
  expect((await receipt.json()).revision).toBe(committedRevision);
  await expect(
    page.getByRole("button", { name: "Guardar cambios", exact: true }),
  ).toBeDisabled();
  const stored = await page.request.get(`/api/v1${draftPath}`);
  expect(stored.status()).toBe(200);
  expect((await stored.json()).revision).toBe(committedRevision);
}
