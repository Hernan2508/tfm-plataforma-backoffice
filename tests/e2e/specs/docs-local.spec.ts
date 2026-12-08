import { test, expect } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fillSecret, textContrastSample } from "../sensitive";

const file = process.env.INC001_FIXTURES;
const fixture =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
const expected = JSON.parse(
  readFileSync(resolve("../../contracts/access.openapi.json"), "utf8").replace(
    /^\uFEFF/,
    "",
  ),
);
test.skip(
  !fixture || !process.env.INC001_BASE_URL,
  "Requiere entrega nueva y ventana explícita de aceptación",
);

test("VT-ARQ-006 docs local sirve contrato63 sin CDN ni credenciales y conserva CSRF", async ({
  page,
  baseURL,
}) => {
  const consoleDiagnostics = {
    resizeObserver: 0,
    pageErrors: 0,
    otherConsoleErrors: 0,
    resourceErrors: [] as { status: string; surface: string }[],
  };
  page.on("pageerror", (error) => {
    consoleDiagnostics.pageErrors += 1;
    if (/ResizeObserver/i.test(error.message))
      consoleDiagnostics.resizeObserver += 1;
  });
  page.on("console", (message) => {
    if (/ResizeObserver/i.test(message.text()))
      consoleDiagnostics.resizeObserver += 1;
    else if (message.type() === "error") {
      consoleDiagnostics.otherConsoleErrors += 1;
      const status = message.text().match(/status of (\d{3})/)?.[1] ?? "other";
      const url = message.location().url;
      const path = url ? new URL(url, baseURL).pathname : "";
      const allowed = [
        "/api/v1/auth/me",
        "/api/v1/auth/csrf",
        "/api/v1/auth/logout",
        "/api/v1/auth/activity",
        "/api/schema/",
      ];
      consoleDiagnostics.resourceErrors.push({
        status,
        surface: allowed.includes(path) ? path : "other",
      });
    }
  });
  await page.emulateMedia({ colorScheme: "light" });
  // Usuario autenticado: no se presupone que /docs deba ser público.
  await page.goto("/login");
  await page
    .getByLabel("Correo", { exact: true })
    .fill(fixture.profiles.admin_visual.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    fixture.profiles.admin_visual.password,
  );
  await page
    .getByRole("button", { name: /entrar|iniciar sesión|acceder/i })
    .click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
  const remote: string[] = [];
  const origin = new URL(baseURL!).origin;
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (["http:", "https:"].includes(url.protocol) && url.origin !== origin) {
      remote.push(url.origin);
      await route.abort();
    } else await route.continue();
  });
  await page.goto("/docs");
  const viewer = page.frameLocator(
    'iframe[title="Contrato y operaciones de la API"]',
  );
  await expect(viewer.locator(".swagger-ui")).toBeVisible();
  await expect(viewer.locator(".swagger-ui .opblock-summary")).toHaveCount(63);
  for (const [theme, button] of [
    ["dark", "Activar tema oscuro"],
    ["light", "Activar tema claro"],
  ]) {
    await page.getByRole("button", { name: button, exact: true }).click();
    await expect(viewer.locator("html")).toHaveAttribute("data-theme", theme);
    const darkSurface = await viewer.locator("body").evaluate(
      (element) =>
        getComputedStyle(element)
          .backgroundColor.match(/[\d.]+/g)!
          .slice(0, 3)
          .map(Number)
          .reduce((a, b) => a + b, 0) < 384,
    );
    expect(darkSurface).toBe(theme === "dark");
    expect(
      await textContrastSample(viewer.locator(".info .title")),
    ).toBeGreaterThanOrEqual(3);
    await page.screenshot({
      path: test.info().outputPath(`bigic-docs-${theme}.png`),
      fullPage: false,
    });
  }
  // Navegar fuera y volver comprueba montaje/desmontaje en una versión fija, sin HMR.
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
  await page.goto("/docs");
  await expect(viewer.locator(".swagger-ui .opblock-summary")).toHaveCount(63);
  const schema = await page.request.get("/api/schema/");
  expect(schema.status()).toBe(200);
  expect(schema.headers()["content-type"]).toContain("json");
  const actual = await schema.json();
  expect(actual.paths).toEqual(expected.paths);
  expect(actual.components.securitySchemes).toEqual(
    expected.components.securitySchemes,
  );
  expect(actual.servers).toEqual(expected.servers);
  expect(remote).toEqual([]);
  const content =
    JSON.stringify(actual) + (await viewer.locator(".swagger-ui").innerText());
  const passwords = Object.values(
    fixture.profiles as Record<string, { password: string }>,
  ).map((profile) => profile.password);
  const cookies = await page.context().cookies();
  expect(
    [...passwords, ...cookies.map((cookie) => cookie.value)].every(
      (value) => !value || !content.includes(value),
    ),
  ).toBe(true);
  // Leer docs no exime mutaciones de CSRF ni destruye una sesión válida.
  const denied = await page.request.post("/api/v1/auth/logout", { data: {} });
  expect(denied.status()).toBe(403);
  expect((await denied.json()).code).toBe("csrf_failed");
  expect((await page.request.get("/api/v1/auth/me")).status()).toBe(200);

  // Estas dos peticiones nacen de Swagger; page.request no acredita Try it out.
  const diagnostics = {
    meRequested: false,
    invalidUrl: false,
    pageErrors: 0,
    failedRequests: 0,
  };
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/auth/me")
      diagnostics.meRequested = true;
  });
  page.on("pageerror", (error) => {
    diagnostics.pageErrors += 1;
    diagnostics.invalidUrl ||= /invalid url|failed to construct.*URL/i.test(
      error.message,
    );
  });
  page.on("requestfailed", () => {
    diagnostics.failedRequests += 1;
  });
  const me = viewer.locator('.opblock[id$="-me"]');
  await me.locator(".opblock-summary").click();
  await me.getByRole("button", { name: "Try it out", exact: true }).click();
  const readResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/auth/me" &&
      response.request().method() === "GET",
    { timeout: 10000 },
  );
  const readExecute = me.getByRole("button", { name: "Execute", exact: true });
  await readExecute.focus();
  await page.keyboard.press("Enter");
  const read = await readResponse.catch((error) => {
    console.log(
      "Diagnóstico Swagger sin cuerpos/cabeceras:",
      JSON.stringify(diagnostics),
    );
    throw error;
  });
  expect(new URL(read.url()).origin === origin).toBe(true);
  expect(read.status()).toBe(200);
  await expect(
    me.locator(".live-responses-table .response-col_status:not(.col_header)"),
  ).toHaveText("200");

  // Cerrar solamente la sesión sintética de este caso es reversible al volver a entrar.
  const logout = viewer.locator('.opblock[id$="-logout"]');
  await logout.locator(".opblock-summary").click();
  await logout.getByRole("button", { name: "Try it out", exact: true }).click();
  // Dejar la cabecera como la presenta Swagger: el usuario no debe copiar CSRF.
  const presentationValue = await logout
    .locator(".parameters tr")
    .filter({ hasText: "X-CSRFToken" })
    .locator("input")
    .inputValue();
  expect(presentationValue === "gestionado-automaticamente").toBe(true);
  const logoutResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/auth/logout" &&
      response.request().method() === "POST",
  );
  const logoutExecute = logout.getByRole("button", {
    name: "Execute",
    exact: true,
  });
  await logoutExecute.focus();
  await page.keyboard.press("Enter");
  const applied = await logoutResponse;
  expect(new URL(applied.url()).origin === origin).toBe(true);
  const csrfHeader = await applied.request().headerValue("x-csrftoken");
  expect(Boolean(csrfHeader) && csrfHeader !== presentationValue).toBe(true);
  expect(applied.status()).toBe(204);
  // clearSession remonta las rutas y elimina el visor con resultados privados.
  await expect(
    page.getByText("Sesión cerrada. Puedes seguir consultando el contrato.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("Consulta pública · Operaciones protegidas por sesión", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(viewer.locator(".swagger-ui .opblock-summary")).toHaveCount(63);
  await expect(viewer.locator(".live-responses-table")).toHaveCount(0);
  const publicContent =
    (await page.locator("body").innerText()) +
    (await viewer.locator("body").innerText());
  expect(
    [
      fixture.profiles.admin_visual.email,
      fixture.profiles.admin_visual.display_name,
    ].every((value) => Boolean(value) && !publicContent.includes(value)),
  ).toBe(true);
  expect((await page.request.get("/api/v1/auth/me")).status()).toBe(403);
  // Nueva identidad real después del retiro: volver al visor no restaura datos anteriores.
  await page.goto("/login");
  await page
    .getByLabel("Correo", { exact: true })
    .fill(fixture.profiles.reader.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    fixture.profiles.reader.password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
  await page.goto("/docs");
  await expect(viewer.locator(".swagger-ui .opblock-summary")).toHaveCount(63);
  await expect(viewer.locator(".live-responses-table")).toHaveCount(0);
  const identityMe = viewer.locator('.opblock[id$="-me"]');
  await identityMe.locator(".opblock-summary").click();
  await identityMe
    .getByRole("button", { name: "Try it out", exact: true })
    .click();
  const identityResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/auth/me" &&
      response.request().method() === "GET",
  );
  await identityMe
    .getByRole("button", { name: "Execute", exact: true })
    .click();
  const identityRead = await identityResponse;
  expect(identityRead.status()).toBe(200);
  expect(
    (await identityRead.json()).user.id === fixture.profiles.reader.id,
  ).toBe(true);
  const identityContent =
    (await page.locator("body").innerText()) +
    (await viewer.locator("body").innerText());
  expect(
    [
      fixture.profiles.admin_visual.email,
      fixture.profiles.admin_visual.display_name,
    ].every((value) => !identityContent.includes(value)),
  ).toBe(true);
  expect(remote).toEqual([]);
  console.log("Consola del visor saneada:", JSON.stringify(consoleDiagnostics));
  expect(consoleDiagnostics.resizeObserver).toBe(0);
  expect(consoleDiagnostics.pageErrors).toBe(0);
});
