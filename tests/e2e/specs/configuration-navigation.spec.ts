import { test, expect, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { fillSecret, logoutFromMenu } from "../sensitive";

const file = process.env.INC001_FIXTURES;
const fixture =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
test.skip(
  !fixture || !process.env.INC001_BASE_URL,
  "Requiere ventana de aceptación y cohorte sintética aislada",
);

async function openActivity(page: Page, role = "admin_visual") {
  await page.goto("/login");
  await page
    .getByLabel("Correo", { exact: true })
    .fill(fixture.profiles[role].email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    fixture.profiles[role].password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
  await page.goto("/audit");
  await expect(
    page.getByRole("group", { name: "Resultados de actividad", exact: true }),
  ).toBeVisible();
}

function resultCards(page: Page) {
  return page.getByRole("group", {
    name: "Resultados de actividad",
    exact: true,
  });
}

async function categoryLabels(page: Page) {
  return (
    await resultCards(page)
      .getByRole("button")
      .locator("small")
      .allTextContents()
  ).map((text) => text.replace(/[\d.,\s]+/g, "").toLowerCase());
}

async function resetFilters(page: Page) {
  const reset = page.getByRole("button", {
    name: /^Restablecer(?: filtros)?$/i,
  });
  await expect(reset).toBeEnabled();
  await reset.click();
  await expect(page.getByLabel("Acción", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Resultado", { exact: true })).toHaveValue("");
  await expect(
    page.getByLabel("Buscar persona por nombre", { exact: true }),
  ).toHaveValue("");
  await expect(
    resultCards(page).getByRole("button", { name: /^Todos/ }),
  ).toHaveAttribute("aria-pressed", "true");
}

test("Configuración Actividad conserva categorías y navegación Todos Aceptada Todos acción día Restablecer", async ({
  page,
}, info) => {
  await openActivity(page);
  const labels = await categoryLabels(page);
  const cards = resultCards(page);
  const all = cards.getByRole("button", { name: /^Todos/ });
  await all.click();
  const accepted = cards.getByRole("button", {
    name: /^(?:Solicitud )?aceptada/i,
  });
  await accepted.scrollIntoViewIfNeeded();
  const before = await cards.boundingBox();
  await accepted.click();
  await expect(accepted).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Resultado", { exact: true })).not.toHaveValue(
    "",
  );
  expect(await categoryLabels(page)).toEqual(labels);
  const after = await cards.boundingBox();
  expect(before && after).toBeTruthy();
  expect(Math.abs(after!.y - before!.y)).toBeLessThanOrEqual(2);
  const summary = page.locator(".activity-summary");
  await summary.screenshot({
    path: info.outputPath("actividad-aceptada-light.png"),
    style: ".topbar, .workspace-sidebar { visibility: hidden !important; }",
  });
  await page
    .getByRole("button", { name: "Activar tema oscuro", exact: true })
    .click();
  await summary.screenshot({
    path: info.outputPath("actividad-aceptada-dark.png"),
    style: ".topbar, .workspace-sidebar { visibility: hidden !important; }",
  });
  await page
    .getByRole("button", { name: "Activar tema claro", exact: true })
    .click();
  await all.click();
  await expect(all).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Resultado", { exact: true })).toHaveValue("");
  const period = await page.getByLabel("Desde", { exact: true }).inputValue();
  const end = await page
    .getByLabel("Hasta (incluido)", { exact: true })
    .inputValue();
  await page
    .locator(".activity-action-list")
    .getByRole("button")
    .first()
    .click();
  await expect(page.getByLabel("Acción", { exact: true })).not.toHaveValue("");
  await resetFilters(page);
  await page.locator(".activity-bars").getByRole("button").first().click();
  await expect(page.getByLabel("Desde", { exact: true })).toHaveValue(
    await page.getByLabel("Hasta (incluido)", { exact: true }).inputValue(),
  );
  await resetFilters(page);
  await expect(page.getByLabel("Desde", { exact: true })).toHaveValue(period);
  await expect(
    page.getByLabel("Hasta (incluido)", { exact: true }),
  ).toHaveValue(end);
  expect(await categoryLabels(page)).toEqual(labels);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: info.outputPath("actividad-navegacion-viewport.png"),
  });
});

test("Configuración Actividad permite recuperar vacío error y respuesta pendiente sin perder controles", async ({
  page,
}, info) => {
  await openActivity(page);
  const labels = await categoryLabels(page);
  const initial = await (
    await page.request.get("/api/v1/access-events/summary")
  ).json();
  let release: () => void = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started: () => void = () => {};
  const intercepted = new Promise<void>((resolve) => {
    started = resolve;
  });
  await page.route("**/api/v1/access-events**", async (route) => {
    const url = new URL(route.request().url());
    const phase = url.searchParams.get("search");
    if (!phase?.startsWith("qa-ux-")) return route.continue();
    if (phase === "qa-ux-slow") {
      started();
      await pending;
    }
    try {
      if (phase === "qa-ux-error") await route.abort("failed");
      else
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(
            url.pathname.endsWith("/summary")
              ? initial
              : { count: 0, next: null, previous: null, results: [] },
          ),
        });
    } catch (error) {
      if (!route.request().failure()) throw error;
    }
  });
  const search = page.getByLabel("Buscar persona por nombre", { exact: true });
  const apply = page.getByRole("button", {
    name: "Aplicar filtros",
    exact: true,
  });
  const heading = page.getByRole("heading", {
    name: "Resumen del periodo",
    exact: true,
  });
  const all = resultCards(page).getByRole("button", { name: /^Todos/ });
  const positions = async () => {
    const scroll = await page.evaluate(() => window.scrollY);
    const boxes = await Promise.all([heading.boundingBox(), all.boundingBox()]);
    expect(boxes.every(Boolean)).toBe(true);
    return boxes.map((box) => ({
      x: box!.x,
      top: box!.y + scroll,
      width: box!.width,
      height: box!.height,
    }));
  };
  try {
    for (const phase of ["empty", "error", "slow"]) {
      await search.fill(`qa-ux-${phase}`);
      const before = await positions();
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: info.outputPath(`actividad-${phase}-antes-viewport.png`),
      });
      await apply.click();
      if (phase === "empty")
        await expect(
          page.getByText("No encontramos actividad con estos filtros.", {
            exact: true,
          }),
        ).toBeVisible();
      if (phase === "error")
        await expect(page.getByRole("alert").first()).toBeVisible();
      if (phase === "slow") {
        await intercepted;
        await expect(
          page
            .getByRole("table", { name: "Registro de actividad", exact: true })
            .locator("tbody tr")
            .first(),
        ).toBeVisible();
        await expect(
          page.locator(".activity-action-list button").first(),
        ).toBeVisible();
        await expect(
          page.locator(".activity-bars button").first(),
        ).toBeVisible();
      }
      await expect(search).toBeEnabled();
      await expect(apply).toBeEnabled();
      await expect(resultCards(page)).toBeVisible();
      expect(await categoryLabels(page)).toEqual(labels);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: info.outputPath(`actividad-${phase}-durante-viewport.png`),
      });
      await page.locator(".activity-summary").screenshot({
        path: info.outputPath(`actividad-${phase}-resumen.png`),
      });
      const during = await positions();
      during.forEach((box, index) => {
        expect(Math.abs(box.top - before[index].top)).toBeLessThanOrEqual(2);
        expect(Math.abs(box.height - before[index].height)).toBeLessThanOrEqual(
          2,
        );
      });
      await resetFilters(page);
      if (phase === "slow") release();
      await expect(
        page.getByRole("table", { name: "Registro de actividad", exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("alert")).toHaveCount(0);
      const after = await positions();
      after.forEach((box, index) =>
        expect(Math.abs(box.top - before[index].top)).toBeLessThanOrEqual(2),
      );
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: info.outputPath(`actividad-${phase}-despues-viewport.png`),
      });
    }
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("Configuración Actividad retira datos retenidos ante 401 y 403 con permisos de sesión todavía presentes", async ({
  page,
}, info) => {
  await openActivity(page, "admin");
  const heading = page.getByRole("heading", {
    name: "Resumen del periodo",
    exact: true,
  });
  const summary = page.locator("section").filter({ has: heading });
  const search = page.getByLabel("Buscar persona por nombre", { exact: true });
  const apply = page.getByRole("button", {
    name: "Aplicar filtros",
    exact: true,
  });
  const me = await (await page.request.get("/api/v1/auth/me")).json();
  expect(
    me.capabilities.some(
      (grant: { capability: string }) => grant.capability === "audit.read",
    ),
  ).toBe(true);
  let status = 403;
  await page.route("**/api/v1/access-events**", async (route) => {
    const url = new URL(route.request().url());
    if (!url.searchParams.get("search")?.startsWith("qa-ux-denied-"))
      return route.continue();
    await route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "forbidden",
          message: "No tienes autorización para consultar esta actividad.",
        },
      }),
    });
  });
  try {
    for (const code of [403, 401]) {
      status = code;
      await expect(
        page.locator(".activity-action-list button").first(),
      ).toBeVisible();
      await search.fill(`qa-ux-denied-${code}`);
      const denied = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            "/api/v1/access-events/summary" &&
          new URL(response.url()).searchParams.get("search") ===
            `qa-ux-denied-${code}`,
      );
      await apply.click();
      expect((await denied).status()).toBe(code);
      await expect(heading).toBeVisible();
      await expect(summary.locator(".activity-action-list button")).toHaveCount(
        0,
      );
      await expect(summary.locator(".activity-bars button")).toHaveCount(0);
      await expect(
        page
          .getByRole("table", { name: "Registro de actividad", exact: true })
          .locator("tbody tr"),
      ).toHaveCount(0);
      await expect(
        summary.getByText(me.user.display_name, {
          exact: true,
        }),
      ).toHaveCount(0);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: info.outputPath(`actividad-privacidad-${code}-viewport.png`),
      });
      await summary.screenshot({
        path: info.outputPath(`actividad-privacidad-${code}-resumen.png`),
      });
      await resetFilters(page);
      await expect(
        page.getByRole("table", { name: "Registro de actividad", exact: true }),
      ).toBeVisible();
    }
  } finally {
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("Configuración Actividad no arrastra el resumen al cambiar de área ni de actor", async ({
  page,
}) => {
  await openActivity(page, "admin");
  const me = await (await page.request.get("/api/v1/auth/me")).json();
  let release: () => void = () => {};
  let started: () => void = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const intercepted = new Promise<void>((resolve) => {
    started = resolve;
  });
  await page.route("**/api/v1/access-events**", async (route) => {
    if (
      new URL(route.request().url()).searchParams.get("scope_id") !==
      me.user.scope_id
    )
      return route.continue();
    started();
    await pending;
    await route.continue();
  });
  try {
    await page
      .getByLabel("Área de acceso", { exact: true })
      .selectOption(me.user.scope_id);
    await page
      .getByRole("button", { name: "Aplicar filtros", exact: true })
      .click();
    await intercepted;
    await expect(
      page.getByRole("heading", { name: "Resumen del periodo", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".activity-action-list button")).toHaveCount(0);
    await expect(page.locator(".activity-bars button")).toHaveCount(0);
    await expect(
      page
        .getByRole("table", { name: "Registro de actividad", exact: true })
        .locator("tbody tr"),
    ).toHaveCount(0);
    release();
    await expect(
      page
        .getByRole("table", { name: "Registro de actividad", exact: true })
        .locator("tbody tr")
        .first(),
    ).toBeVisible();
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
  await logoutFromMenu(page);
  await expect(
    page.getByRole("heading", { name: "Inicia sesión", exact: true }),
  ).toBeVisible();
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
  await page.goto("/audit");
  await expect(
    page.getByRole("heading", { name: "Actividad", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("group", { name: "Resultados de actividad", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(".activity-action-list button")).toHaveCount(0);
  await expect(
    page.getByRole("table", { name: "Registro de actividad", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.locator("main").getByText(me.user.display_name, { exact: true }),
  ).toHaveCount(0);
});
