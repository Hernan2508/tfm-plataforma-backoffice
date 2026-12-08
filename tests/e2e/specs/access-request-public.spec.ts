import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { assertBrowserContract, browserQA } from "../isolated-browser-context";

// Prepared only: runtime execution requires the source freeze and Root window.
// B01 uses no login, mail delivery or request submission.
function requireApprovedQA() {
  expect(process.env.INC001_QA_ACCESS_REQUEST).toBe("contract119-approved");
  if (!browserQA())
    expect(process.env.INC001_BASE_URL).toBe("http://127.0.0.1:15176");
  expect(process.env.INC001_MAILPIT_URL || "").toBe("");
  expect(test.info().project.name).toBe("desktop");
  expect(test.info().config.workers).toBe(1);
  expect(test.info().project.retries).toBe(0);
  expect(test.info().project.use.trace).toBe("off");
  expect(test.info().project.use.video).toBe("off");
  expect(test.info().project.use.screenshot).toBe("off");
  expect(test.info().project.use.storageState).toBeUndefined();
  assertBrowserContract(
    "570af772ac9e7507b881de8dcedb8b964a336eaac86a540ffa3364fad13cd1fd",
  );
}

test("AR-B01 entrada publica 320 oscuro teclado y confirmacion explicita sin alta", async ({
  page,
}) => {
  requireApprovedQA();
  let writes = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/auth/access-requests")
    )
      writes++;
  });
  await page.goto("/login");
  await page
    .getByRole("link", { name: "Solicitar acceso", exact: true })
    .click();
  await expect(page).toHaveURL(/\/create-access$/);
  await expect(
    page.getByRole("heading", { name: "Solicitar acceso", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Nombres", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Apellidos", { exact: true })).toBeVisible();
  await expect(
    page.getByLabel("Correo electrónico", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /^COM\b/ })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /^STC\b/ })).toBeVisible();
  await expect(
    page.getByLabel("¿Para qué necesitas acceso?", { exact: true }),
  ).toHaveAttribute("maxlength", "500");
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Solicitar acceso", exact: true }),
  ).toBeEnabled();
  await page.screenshot({
    path: test.info().outputPath("solicitud-desktop.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 320, height: 844 });
  if ((await page.locator("html").getAttribute("data-theme")) !== "dark")
    await page
      .getByRole("button", { name: "Activar tema oscuro", exact: true })
      .click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByLabel("Nombres", { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    )
    .toBe(true);
  await page.getByLabel("Nombres", { exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Apellidos", { exact: true })).toBeFocused();
  await page.screenshot({
    path: test.info().outputPath("solicitud-320-oscuro.png"),
    fullPage: true,
  });
  expect(writes).toBe(0);
  await invalidConfirmation(page);
});

async function invalidConfirmation(page: Page) {
  const token = "qa-invalid-" + randomUUID() + randomUUID();
  let confirmations = 0;
  let tokenInRequestURL = false;
  page.on("request", (request) => {
    if (request.url().includes(token)) tokenInRequestURL = true;
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/v1/auth/access-requests/confirm"
    )
      confirmations++;
  });
  await page.goto("/access-requests/confirm#token=" + token);
  await expect(
    page.getByRole("heading", { name: "Confirma tu correo", exact: true }),
  ).toBeVisible();
  await expect.poll(() => new URL(page.url()).hash).toBe("");
  const button = page.getByRole("button", {
    name: "Confirmar correo",
    exact: true,
  });
  await expect(button).toBeEnabled();
  expect(confirmations).toBe(0);
  const response = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        "/api/v1/auth/access-requests/confirm",
  );
  await button.focus();
  await page.keyboard.press("Enter");
  expect((await response).status()).toBe(400);
  await expect(page.getByRole("alert")).toContainText(
    "El enlace no es válido o ha vencido",
  );
  expect(confirmations).toBe(1);
  expect(tokenInRequestURL).toBe(false);
  expect(
    (await page.context().cookies()).some(
      (cookie) => cookie.name === "tfm_sessionid",
    ),
  ).toBe(false);
  expect(
    await page.evaluate(
      (value) =>
        [...Object.values(localStorage), ...Object.values(sessionStorage)].some(
          (item) => item.includes(value),
        ),
      token,
    ),
  ).toBe(false);
  await page.reload();
  await expect(page.getByRole("alert")).toContainText(
    "El enlace no es válido o ha vencido",
  );
  await expect(
    page.getByRole("button", { name: "Confirmar correo", exact: true }),
  ).toHaveCount(0);
  expect(confirmations).toBe(1);
}
