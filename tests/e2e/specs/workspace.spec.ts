import { test, expect, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import {
  fillSecret,
  openNavigation,
  openUserMenu,
  logoutFromMenu,
  textContrastSample,
} from "../sensitive";

const file = process.env.INC001_FIXTURES;
const fixture =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
test.skip(
  !fixture || !process.env.INC001_BASE_URL,
  "Requiere entrega BIGIC estable y fixtures propias",
);

async function login(page: Page, role: string) {
  await page.goto("/login");
  await page
    .getByLabel("Correo", { exact: true })
    .fill(fixture.profiles[role].email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    fixture.profiles[role].password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
}

async function privateDataGone(page: Page, role: string) {
  await expect(
    page.getByRole("heading", { name: "Inicia sesión", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Principal" })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: "Notificaciones", exact: true }),
  ).toHaveCount(0);
  const content = await page.locator("body").innerText();
  expect(
    [fixture.profiles[role].email, fixture.profiles[role].display_name].every(
      (value) => Boolean(value) && !content.includes(value),
    ),
  ).toBe(true);
}

test("PA-ACC-010 BIGIC categorías grupos y borradores sin operación inventada", async ({
  page,
}) => {
  await login(page, "reader");
  const main = page.locator("main");
  for (const label of ["Configuración", "Maestras", "ETL", "Reportería"])
    await expect(
      main
        .locator(".home-links")
        .getByRole("link", { name: new RegExp(`^${label}`) }),
    ).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: test.info().outputPath("bigic-inicio-lector-categorias.png"),
    fullPage: true,
  });
  await main.getByRole("link", { name: /^Maestras/ }).click();
  await expect(
    main.getByRole("heading", { name: "Maestras", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("bigic-maestras-borradores.png"),
    fullPage: true,
  });
  const nav = await openNavigation(page);
  await expect(
    nav.getByRole("button", { name: "Maestras", exact: true }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(
    nav.getByRole("button", { name: "Maestras", exact: true }),
  ).toHaveClass(/is-current/);
  for (const [slug, label] of [
    ["personal", "Maestra de Personal"],
    ["matriz-unica", "Matriz Única"],
    ["sla", "Matriz SLA"],
    ["backs-agrupados", "Matriz de Backs Agrupados"],
  ]) {
    await page.goto(`/masters/drafts/${slug}`);
    await expect(
      main.getByRole("heading", { name: label, exact: true }),
    ).toBeVisible();
    await expect(main.getByText("Borrador", { exact: true })).toBeVisible();
    await expect(
      main.getByText(
        /No contiene registros ni permite importar, editar o publicar datos/,
      ),
    ).toBeVisible();
    await expect(main.locator("form, table, input[type=file]")).toHaveCount(0);
    await expect(
      (await openNavigation(page)).getByRole("link", {
        name: `${label} Borrador`,
        exact: true,
      }),
    ).toHaveAttribute("aria-current", "page");
  }
  for (const [route, heading, group, link] of [
    ["/etl", "ETL", "ETL", "Integración de datos Próximamente"],
    ["/reports", "Reportería", "Reportería", "Reportes Próximamente"],
  ]) {
    await page.goto(route);
    await expect(
      main.getByRole("heading", { name: heading, exact: true }),
    ).toBeVisible();
    await expect(main.getByText("Próximamente", { exact: true })).toBeVisible();
    await expect(
      main.getByText(
        "Próximamente podrás consultar las opciones disponibles en esta sección.",
      ),
    ).toBeVisible();
    await expect(main.locator("form, table")).toHaveCount(0);
    const navigation = await openNavigation(page);
    await expect(
      navigation.getByRole("button", { name: group, exact: true }),
    ).toHaveClass(/is-current/);
    await expect(
      navigation.getByRole("link", { name: link, exact: true }),
    ).toHaveAttribute("aria-current", "page");
  }
});

test("PA-ACC-010 BIGIC menú usuario identidad perfil Escape foco y Salir", async ({
  page,
}) => {
  await login(page, "empty");
  const account = fixture.profiles.empty;
  const trigger = page.getByRole("button", {
    name: `Menú de ${account.display_name}`,
    exact: true,
  });
  await expect(trigger.locator(".avatar")).toHaveText(
    account.display_name.slice(0, 1).toUpperCase(),
  );
  await expect(page.locator(".sidebar-bottom .identity")).toHaveCount(0);
  await trigger.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("dialog", { name: "Mi cuenta", exact: true });
  await expect(
    menu.getByText(account.display_name, { exact: true }),
  ).toBeVisible();
  await expect(menu.getByText(account.email, { exact: true })).toBeVisible();
  await expect(
    menu.getByRole("link", { name: "Mi perfil", exact: true }),
  ).toBeFocused();
  await page.screenshot({
    path: test.info().outputPath("bigic-menu-usuario.png"),
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page
    .getByRole("heading", { name: "Áreas de trabajo", exact: true })
    .click();
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await (
    await openUserMenu(page)
  )
    .getByRole("link", { name: "Mi perfil", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Mi perfil", exact: true }),
  ).toBeVisible();
  await logoutFromMenu(page);
  await privateDataGone(page, "empty");
  expect((await page.request.get("/api/v1/auth/me")).status()).toBe(403);
});

async function baseContrast(page: Page) {
  const ratio = await page.locator("h1").evaluate((element) => {
    const rgb = (color: string) =>
      color
        .match(/[\d.]+/g)!
        .slice(0, 3)
        .map(Number)
        .map((v) => {
          const x = v / 255;
          return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
        });
    let parent: Element | null = element;
    let background = "rgb(255, 255, 255)";
    while (parent) {
      const color = getComputedStyle(parent).backgroundColor;
      if (color !== "transparent" && !color.endsWith(", 0)")) {
        background = color;
        break;
      }
      parent = parent.parentElement;
    }
    const luminance = (color: string) =>
      rgb(color).reduce(
        (sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index],
        0,
      );
    const foreground = luminance(getComputedStyle(element).color);
    const backdrop = luminance(background);
    return (
      (Math.max(foreground, backdrop) + 0.05) /
      (Math.min(foreground, backdrop) + 0.05)
    );
  });
  expect(ratio).toBeGreaterThanOrEqual(3);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

test("PA-ACC-010 BIGIC claro oscuro persiste tras recarga Inicio y login", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/login");
  await page
    .getByRole("button", { name: "Activar tema oscuro", exact: true })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await baseContrast(page);
  await page.screenshot({
    path: test.info().outputPath("bigic-login-oscuro.png"),
    fullPage: true,
  });
  await login(page, "admin_visual");
  await baseContrast(page);
  await page.screenshot({
    path: test.info().outputPath("bigic-inicio-oscuro.png"),
    fullPage: true,
  });
  await page.goto("/configuration");
  await expect(
    page.getByRole("heading", { name: "Configuración", exact: true }),
  ).toBeVisible();
  expect(
    await textContrastSample(page.locator("main .home-link strong").first()),
  ).toBeGreaterThanOrEqual(4.5);
  await page.goto("/users");
  await expect(
    page.getByRole("table", { name: "Cuentas autorizadas" }),
  ).toBeVisible();
  expect(
    await textContrastSample(page.locator("main th").first()),
  ).toBeGreaterThanOrEqual(4.5);
  await page.screenshot({
    path: test.info().outputPath("bigic-cuentas-oscuro.png"),
    fullPage: false,
  });
  await page.goto("/");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page
    .getByRole("button", { name: "Activar tema claro", exact: true })
    .click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await baseContrast(page);
  await page.screenshot({
    path: test.info().outputPath("bigic-inicio-claro.png"),
    fullPage: true,
  });
  await page.goto("/configuration");
  await expect(
    page.getByRole("heading", { name: "Configuración", exact: true }),
  ).toBeVisible();
  expect(
    await textContrastSample(page.locator("main .home-link strong").first()),
  ).toBeGreaterThanOrEqual(4.5);
  await page.goto("/users");
  await expect(
    page.getByRole("table", { name: "Cuentas autorizadas" }),
  ).toBeVisible();
  expect(
    await textContrastSample(page.locator("main th").first()),
  ).toBeGreaterThanOrEqual(4.5);
  await page.screenshot({
    path: test.info().outputPath("bigic-cuentas-claro.png"),
    fullPage: false,
  });
  await logoutFromMenu(page);
  await privateDataGone(page, "admin_visual");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await baseContrast(page);
  await page.screenshot({
    path: test.info().outputPath("bigic-login-claro.png"),
    fullPage: true,
  });
});

test("PA-ACC-010 BIGIC Inicio menú activo y navegación autorizada", async ({
  page,
}) => {
  await login(page, "admin_visual");
  await page.screenshot({
    path: test.info().outputPath("bigic-inicio.png"),
    fullPage: true,
  });
  const nav = await openNavigation(page);
  await expect(
    nav.getByRole("link", { name: "Inicio", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await nav.getByRole("link", { name: "Cuentas", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Cuentas", exact: true }),
  ).toBeVisible();
  const nextNav = await openNavigation(page);
  await expect(
    nextNav.getByRole("link", { name: "Cuentas", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    nextNav.getByRole("link", { name: "Inicio", exact: true }),
  ).not.toHaveAttribute("aria-current", "page");
});

test("PA-ACC-007 BIGIC rutas directas exigen sesión y facultades de Maestras", async ({
  page,
}) => {
  for (const route of [
    "/",
    "/configuration",
    "/masters",
    "/masters/drafts",
    "/masters/drafts/personal",
    "/etl",
    "/reports",
  ]) {
    await page.goto(route);
    await expect(
      page.getByRole("heading", { name: "Inicia sesión", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Principal" }),
    ).toHaveCount(0);
  }
  await login(page, "empty");
  const masters = await page.request.get("/api/v1/masters");
  expect(masters.status()).toBe(200);
  expect((await masters.json()).results).toEqual([]);
  for (const route of [
    "/masters/drafts",
    "/masters/drafts/personal",
    "/masters/drafts/matriz-unica",
    "/masters/drafts/sla",
    "/masters/drafts/backs-agrupados",
  ]) {
    await page.goto(route);
    await expect(
      page.getByText("No tienes facultad para consultar esta sección.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.locator("main .home-links, main form, main table"),
    ).toHaveCount(0);
  }
  await page.goto("/masters");
  await expect(
    page.getByText("No tienes facultad para consultar esta sección.", {
      exact: true,
    }),
  ).toBeVisible();
  for (const heading of [
    "Maestra de Personal",
    "Matriz Única",
    "Matriz SLA",
    "Matriz de Backs Agrupados",
  ]) {
    await expect(
      page.getByRole("heading", { name: heading, exact: true }),
    ).toHaveCount(0);
  }
});

test("PA-ACC-010 BIGIC notificaciones vacías teclado exterior y retorno de foco", async ({
  page,
}) => {
  await login(page, "reader");
  const trigger = page.getByRole("button", {
    name: "Notificaciones",
    exact: true,
  });
  expect((await trigger.innerText()).trim()).toBe("");
  await expect(trigger.locator("svg")).toHaveAttribute("aria-hidden", "true");
  await trigger.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", {
    name: "Notificaciones",
    exact: true,
  });
  await expect(panel).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(
    panel.getByRole("button", { name: "Cerrar notificaciones", exact: true }),
  ).toBeFocused();
  await expect(
    panel.getByText("Aquí aparecerán tus notificaciones", { exact: true }),
  ).toBeVisible();
  await expect(
    panel.getByText(
      /Los avisos estarán disponibles cuando se incorporen los procesos/,
    ),
  ).toBeVisible();
  await expect(panel.getByRole("listitem")).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: test.info().outputPath("bigic-notificaciones-vacias.png"),
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(panel).toBeVisible();
  await page
    .getByRole("heading", { name: "Áreas de trabajo", exact: true })
    .click();
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await panel
    .getByRole("button", { name: "Cerrar notificaciones", exact: true })
    .click();
  await expect(trigger).toBeFocused();
});

test("PA-ACC-007 BIGIC sin facultades no muestra ni permite administración", async ({
  page,
}) => {
  await login(page, "empty");
  const nav = await openNavigation(page);
  for (const label of ["Cuentas", "Facultades", "Catálogo", "Auditoría"]) {
    await expect(
      nav.getByRole("link", { name: label, exact: true }),
    ).toHaveCount(0);
    await expect(
      page
        .locator(".home-links")
        .getByRole("link", { name: new RegExp(label) }),
    ).toHaveCount(0);
  }
  expect((await page.request.get("/api/v1/users")).status()).toBe(403);
  await page.goto("/users");
  await expect(
    page.getByRole("table", { name: "Cuentas autorizadas" }),
  ).toHaveCount(0);
  await expect(
    page.getByText("No tienes facultad para consultar esta sección.", {
      exact: true,
    }),
  ).toBeVisible();
  await logoutFromMenu(page);
  await privateDataGone(page, "empty");
  expect((await page.request.get("/api/v1/auth/me")).status()).toBe(403);
});

test("PA-ACC-008 BIGIC respuesta session_expired retira Inicio y panel privados", async ({
  page,
}) => {
  await login(page, "reader");
  await page
    .getByRole("button", { name: "Notificaciones", exact: true })
    .click();
  // Prueba de reacción UI: respuesta de expiración controlada; no acredita el TTL del servidor.
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ code: "session_expired" }),
    }),
  );
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await privateDataGone(page, "reader");
  await expect(
    page.getByRole("dialog", { name: "Notificaciones", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText(/Tu sesión terminó/)).toBeVisible();
});
