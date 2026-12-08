import { test, expect, type Page } from "@playwright/test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createAppContext, fillSecret, logoutFromMenu } from "../sensitive";

test.skip(
  !process.env.INC001_BASE_URL,
  "Requiere nueva entrega estable de aceptación",
);

async function geometry(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  const box = await page.locator(".access-panel").boundingBox();
  expect(Boolean(box)).toBe(true);
  return box!;
}

test("Login Recuérdame siete días cookie privada crédito centrado y logout", async ({
  page,
  browser,
}, info) => {
  test.setTimeout(90_000);
  const file = process.env.INC001_FIXTURES;
  test.skip(!file || !existsSync(file), "Requiere cohorte sintética propia");
  const fixture = JSON.parse(readFileSync(file!, "utf8"));
  const account = fixture.profiles.reader;
  const remember = info.project.name === "desktop";
  await page.goto("/login");
  const checkbox = page.getByRole("checkbox", {
    name: "Recuérdame",
    exact: true,
  });
  await expect(checkbox).not.toBeChecked();
  await page.getByLabel("Contraseña", { exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "Mostrar contraseña", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(checkbox).toBeFocused();
  await page.keyboard.press("Space");
  await expect(checkbox).toBeChecked();
  await page.keyboard.press("Space");
  await expect(checkbox).not.toBeChecked();
  await checkbox.setChecked(remember);
  const centers: number[] = [];
  for (const theme of ["light", "dark"] as const) {
    const toggle = page.getByRole("button", {
      name: theme === "light" ? "Activar tema claro" : "Activar tema oscuro",
      exact: true,
    });
    if (await toggle.isVisible()) await toggle.click();
    await expect(checkbox).toBeChecked({ checked: remember });
    const credit = page.locator(".access-credit");
    await expect(credit).toHaveText("Desarrollado por el equipo de BIGIC");
    const offset = await credit.evaluate((element) => {
      const panel = element.closest(".access-panel")!.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(element);
      const text = range.getBoundingClientRect();
      return Math.abs(
        text.left + text.width / 2 - panel.left - panel.width / 2,
      );
    });
    centers.push(offset);
    expect(offset).toBeLessThanOrEqual(2);
    await noOverflow(page);
    await page.screenshot({
      path: info.outputPath(`login-recordar-${theme}.png`),
      fullPage: true,
    });
  }
  const storage = () =>
    page.evaluate(async () => ({
      local: Object.keys(localStorage).sort(),
      session: Object.keys(sessionStorage).sort(),
      databases: (await indexedDB.databases())
        .map((database) => database.name)
        .sort(),
    }));
  const beforeStorage = await storage();
  expect(beforeStorage.local).toEqual(["bigic-theme"]);
  expect(beforeStorage.session).toEqual([]);
  await page.getByLabel("Correo", { exact: true }).fill(account.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    account.password,
  );
  const loginResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/auth/login" &&
      response.request().method() === "POST",
    { timeout: 15_000 },
  );
  const beforeLogin = Date.now();
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  expect((await loginResponse).status()).toBe(200);
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
  const afterLogin = Date.now();
  expect(await storage()).toEqual(beforeStorage);
  const cookies = await page.context().cookies();
  const sessionCookie = cookies.find(
    (cookie) => cookie.name === "tfm_sessionid",
  );
  expect(
    Boolean(sessionCookie),
    "Cookie de sesión presente, valor omitido",
  ).toBe(true);
  expect(sessionCookie!.httpOnly).toBe(true);
  expect(sessionCookie!.sameSite).toBe("Lax");
  expect(
    await page.evaluate(() => document.cookie.includes("tfm_sessionid=")),
  ).toBe(false);
  const meResponse = await page.request.get("/api/v1/auth/me");
  expect(meResponse.status()).toBe(200);
  const metadata = (await meResponse.json()).session;
  const absolute = Date.parse(metadata.absolute_expires_at);
  const idle = Date.parse(metadata.idle_expires_at);
  const absoluteSeconds = remember ? 604_800 : 28_800;
  expect(absolute).toBeGreaterThanOrEqual(
    beforeLogin + absoluteSeconds * 1000 - 2000,
  );
  expect(absolute).toBeLessThanOrEqual(
    afterLogin + absoluteSeconds * 1000 + 2000,
  );
  if (remember) {
    expect(idle === absolute).toBe(true);
    expect(
      Math.abs(sessionCookie!.expires * 1000 - absolute),
    ).toBeLessThanOrEqual(2000);
  } else {
    expect(sessionCookie!.expires).toBe(-1);
    expect(Math.abs(idle - Date.now() - 1_800_000)).toBeLessThanOrEqual(15_000);
  }
  const repeated = await page.request.get("/api/v1/auth/me");
  expect(repeated.status()).toBe(200);
  expect(
    (await repeated.json()).session.absolute_expires_at ===
      metadata.absolute_expires_at,
  ).toBe(true);
  const repeatedCookies = await page.context().cookies();
  expect(
    repeatedCookies.find((cookie) => cookie.name === "tfm_sessionid")?.expires,
  ).toBe(sessionCookie!.expires);
  repeatedCookies.splice(0);
  let recovered = false;
  try {
    if (remember) {
      const restored = await createAppContext(browser);
      try {
        try {
          await restored.addCookies(cookies);
        } catch {
          throw new Error(
            "No se pudo restaurar la sesión en memoria; valores omitidos.",
          );
        }
        const restoredPage = await restored.newPage();
        await restoredPage.goto("/");
        await expect(
          restoredPage.getByRole("heading", { name: "Inicio", exact: true }),
        ).toBeVisible();
        const restoredMe = await restoredPage.request.get("/api/v1/auth/me");
        expect(restoredMe.status()).toBe(200);
        expect(
          (await restoredMe.json()).session.absolute_expires_at ===
            metadata.absolute_expires_at,
        ).toBe(true);
        recovered = true;
        await logoutFromMenu(restoredPage);
        await expect(restoredPage).toHaveURL(/\/login$/);
      } finally {
        await restored.close();
      }
    } else {
      await logoutFromMenu(page);
      await expect(page).toHaveURL(/\/login$/);
    }
    const replay = await createAppContext(browser);
    try {
      try {
        await replay.addCookies(cookies);
      } catch {
        throw new Error(
          "No se pudo preparar la comprobación de revocación en memoria; valores omitidos.",
        );
      }
      const denied = await replay.request.get("/api/v1/auth/me");
      expect(denied.status()).toBe(403);
    } finally {
      await replay.close();
    }
    writeFileSync(
      info.outputPath("login-recordar-metadatos.json"),
      JSON.stringify(
        {
          remember_me: remember,
          http_only: sessionCookie!.httpOnly,
          browser_session_cookie: sessionCookie!.expires === -1,
          absolute_seconds: absoluteSeconds,
          idle_seconds: remember ? 604_800 : 1800,
          restored_in_new_context: recovered,
          logout_replay_denied: true,
          credential_storage_unchanged: true,
          credit_center_offsets_px: centers,
        },
        null,
        2,
      ),
    );
  } finally {
    cookies.splice(0);
  }
});

async function captureAccessThemes(page: Page, name: string) {
  const baseline = await geometry(page);
  for (const [theme, button] of [
    ["light", undefined],
    ["dark", "Activar tema oscuro"],
  ] as const) {
    if (button)
      await page.getByRole("button", { name: button, exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const box = await geometry(page);
    for (const key of ["x", "y", "width", "height"] as const)
      expect(Math.abs(box[key] - baseline[key])).toBeLessThanOrEqual(2);
    await noOverflow(page);
    const centers = await page.locator(".access-panel").evaluate((panel) => {
      const bounds = panel.getBoundingClientRect();
      const center = bounds.x + bounds.width / 2;
      const brand = panel.querySelector(".bigic-brand")!;
      const boxes = Array.from(brand.children).map((child) =>
        child.getBoundingClientRect(),
      );
      const brandCenter =
        (Math.min(...boxes.map((box) => box.left)) +
          Math.max(...boxes.map((box) => box.right))) /
        2;
      const textCenter = (selector: string) => {
        const range = document.createRange();
        range.selectNodeContents(panel.querySelector(selector)!);
        const box = range.getBoundingClientRect();
        return box.x + box.width / 2;
      };
      return [
        Math.abs(brandCenter - center),
        Math.abs(textCenter("h1") - center),
        Math.abs(textCenter(".access-eyebrow") - center),
      ];
    });
    for (const offset of centers) expect(offset).toBeLessThanOrEqual(2);
    if (page.viewportSize()!.width === 320) {
      const gap = await page
        .locator(".access-panel-brand")
        .evaluate((header) => {
          const boxes = Array.from(
            header.querySelector(".bigic-brand")!.children,
          ).map((child) => child.getBoundingClientRect());
          const brand = {
            left: Math.min(...boxes.map((box) => box.left)),
            right: Math.max(...boxes.map((box) => box.right)),
            top: Math.min(...boxes.map((box) => box.top)),
            bottom: Math.max(...boxes.map((box) => box.bottom)),
          };
          const control = header
            .querySelector(".theme-button")!
            .getBoundingClientRect();
          return Math.max(
            control.left - brand.right,
            brand.left - control.right,
            control.top - brand.bottom,
            brand.top - control.bottom,
          );
        });
      expect(gap).toBeGreaterThanOrEqual(8);
    }
    await page.screenshot({
      path: test.info().outputPath(`wallpaper-${name}-${theme}.png`),
      fullPage: true,
    });
  }
  await page
    .getByRole("button", { name: "Activar tema claro", exact: true })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
}

test("PA-ACC-010 BIGIC card centrada realmente en pantalla grande", async ({
  page,
}, info) => {
  test.skip(
    info.project.name !== "desktop",
    "Centrado grande; móvil conserva crecimiento y reflow",
  );
  for (const height of [1080, 930]) {
    await page.setViewportSize({ width: 1920, height });
    await page.goto("/login");
    let baseline: Awaited<ReturnType<typeof geometry>> | undefined;
    for (const [route, heading, name] of [
      ["/login", "Inicia sesión", "login"],
      ["/password-reset", "Recupera tu contraseña", "recuperacion"],
      ["/create-access", "Crear tu acceso", "crear-acceso"],
    ]) {
      if (route !== "/login") {
        if (route === "/password-reset")
          await page
            .getByRole("link", {
              name: "¿Olvidaste tu contraseña?",
              exact: true,
            })
            .click();
        else {
          await page
            .getByRole("link", { name: "Volver al acceso", exact: true })
            .click();
          await page
            .getByRole("link", { name: "Activar mi cuenta", exact: true })
            .click();
        }
      }
      await expect(
        page.getByRole("heading", { name: heading, exact: true }),
      ).toBeVisible();
      const panel = await geometry(page);
      baseline ??= panel;
      for (const key of ["x", "y", "width", "height"] as const)
        expect(Math.abs(panel[key] - baseline[key])).toBeLessThanOrEqual(2);
      const card = await page.locator(".access-grid").boundingBox();
      const usableArea = await page.locator(".access-screen").boundingBox();
      expect(Boolean(card)).toBe(true);
      expect(Boolean(usableArea)).toBe(true);
      expect(card!.y).toBeGreaterThanOrEqual(0);
      expect(card!.y + card!.height).toBeLessThanOrEqual(height);
      expect(
        Math.abs(card!.y - (height - card!.y - card!.height)),
      ).toBeLessThanOrEqual(2);
      expect(
        Math.abs(
          card!.x -
            usableArea!.x -
            (usableArea!.x + usableArea!.width - card!.x - card!.width),
        ),
      ).toBeLessThanOrEqual(2);
      await noOverflow(page);
      await page.screenshot({
        path: info.outputPath(`bigic-${name}-1920x${height}.png`),
        fullPage: true,
      });
    }
  }
});

test("PA-ACC-010 BIGIC marca SVG y favicon local compartidos con Inicio", async ({
  page,
}, info) => {
  const file = process.env.INC001_FIXTURES;
  test.skip(
    !file || !existsSync(file),
    "Marca reutilizada requiere fixture sintética",
  );
  const fixture = JSON.parse(readFileSync(file!, "utf8"));
  let oldPngRequested = false;
  page.on("request", (request) => {
    oldPngRequested ||= /bigic[^/]*\.png(?:$|\?)/i.test(request.url());
  });
  await page.goto("/login");
  const icon = page.locator('link[rel="icon"]');
  await expect(icon).toHaveAttribute("type", "image/svg+xml");
  const favicon = new URL((await icon.getAttribute("href"))!, page.url());
  expect(favicon.origin === new URL(page.url()).origin).toBe(true);
  const response = await page.request.get(favicon.href);
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("image/svg+xml");
  const faviconText = await response.text();
  expect(
    await page.evaluate(
      (text) =>
        new DOMParser().parseFromString(text, "image/svg+xml").documentElement
          .localName === "svg",
      faviconText,
    ),
  ).toBe(true);
  for (const state of ["acceso", "inicio"]) {
    const symbol = page.locator(".bigic-symbol").first();
    await expect(symbol).toBeVisible();
    const image = symbol.locator("img");
    if (await image.count()) {
      expect(
        /\.svg(?:$|\?)|^data:image\/svg\+xml[;,]/i.test(
          (await image.getAttribute("src"))!,
        ),
      ).toBe(true);
      expect(
        await image.evaluate((element) => {
          const src = (element as HTMLImageElement).src;
          if (!src.startsWith("data:")) return true;
          const comma = src.indexOf(",");
          const text = src.slice(0, comma).includes(";base64")
            ? atob(src.slice(comma + 1))
            : decodeURIComponent(src.slice(comma + 1));
          return (
            new DOMParser().parseFromString(text, "image/svg+xml")
              .documentElement.localName === "svg"
          );
        }),
      ).toBe(true);
      expect(
        await image.evaluate(
          (element) =>
            (element as HTMLImageElement).complete &&
            (element as HTMLImageElement).naturalWidth > 0,
        ),
      ).toBe(true);
    } else await expect(symbol.locator("svg")).toBeVisible();
    expect(oldPngRequested).toBe(false);
    await page.screenshot({
      path: info.outputPath(`bigic-marca-${state}.png`),
      fullPage: true,
    });
    if (state === "acceso") {
      await page
        .getByLabel("Correo", { exact: true })
        .fill(fixture.profiles.admin_visual.email);
      await fillSecret(
        page.getByLabel("Contraseña", { exact: true }),
        fixture.profiles.admin_visual.password,
      );
      await page.getByRole("button", { name: "Entrar", exact: true }).click();
      await expect(
        page.getByRole("heading", { name: "Inicio", exact: true }),
      ).toBeVisible();
    }
  }
});

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  for (const alert of await page.getByRole("alert").all()) {
    const panel = await page.locator(".access-panel").boundingBox();
    const box = await alert.boundingBox();
    expect(Boolean(panel && box)).toBe(true);
    expect(
      box!.x >= panel!.x &&
        box!.x + box!.width <= panel!.x + panel!.width &&
        box!.y >= panel!.y &&
        box!.y + box!.height <= panel!.y + panel!.height,
    ).toBe(true);
  }
}

async function anchor(page: Page, selector: "heading" | "email") {
  const locator =
    selector === "heading"
      ? page.locator(".access-panel h1")
      : page.getByLabel("Correo", { exact: true });
  const box = await locator.boundingBox();
  expect(Boolean(box)).toBe(true);
  return box!;
}

test("PA-ACC-010 BIGIC acceso conserva anclaje y anchura entre rutas y errores", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  if (test.info().project.name === "desktop")
    await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/login");
  await expect(
    page.getByRole("heading", { name: "Inicia sesión", exact: true }),
  ).toBeVisible();
  const baseline = await geometry(page);
  const headingBaseline = await anchor(page, "heading");
  const emailBaseline = await anchor(page, "email");
  if (test.info().project.name === "desktop") {
    expect(baseline.y).toBeGreaterThanOrEqual(0);
    expect(baseline.y + baseline.height).toBeLessThanOrEqual(768);
    const story = await page.locator(".access-story").boundingBox();
    expect(Boolean(story)).toBe(true);
    expect(story!.y).toBeGreaterThanOrEqual(0);
    expect(story!.y + story!.height).toBeLessThanOrEqual(768);
  }
  await page.screenshot({
    path: test.info().outputPath("bigic-login.png"),
    fullPage: true,
  });
  await captureAccessThemes(page, "login");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByLabel("Correo", { exact: true })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await noOverflow(page);
  const errorBox = await geometry(page);
  const errorCard = (await page.locator(".access-grid").boundingBox())!;
  const positioning = await page
    .locator(".access-screen")
    .evaluate((element) => ({
      padding: parseFloat(getComputedStyle(element).paddingTop),
      scroll: window.scrollY,
      height: window.innerHeight,
    }));
  const expectedTop = Math.max(
    positioning.padding,
    (positioning.height - errorCard.height) / 2,
  );
  expect(
    Math.abs(errorCard.y + positioning.scroll - expectedTop),
  ).toBeLessThanOrEqual(2);
  expect(errorBox.y + positioning.scroll).toBeGreaterThanOrEqual(0);
  if (test.info().project.name === "desktop")
    expect(
      Math.abs(
        errorBox.y - (errorCard.y + (errorCard.height - errorBox.height) / 2),
      ),
    ).toBeLessThanOrEqual(2);
  expect(Math.abs(errorBox.x - baseline.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(errorBox.width - baseline.width)).toBeLessThanOrEqual(2);
  await page.screenshot({
    path: test.info().outputPath("bigic-login-error.png"),
    fullPage: true,
  });

  await page
    .getByRole("link", { name: "¿Olvidaste tu contraseña?", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Recupera tu contraseña", exact: true }),
  ).toBeVisible();
  const recovery = await geometry(page);
  expect(
    Math.abs((await anchor(page, "heading")).y - headingBaseline.y),
  ).toBeLessThanOrEqual(2);
  expect(
    Math.abs((await anchor(page, "email")).y - emailBaseline.y),
  ).toBeLessThanOrEqual(2);
  expect(Math.abs(recovery.y - baseline.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(recovery.x - baseline.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(recovery.width - baseline.width)).toBeLessThanOrEqual(2);
  if (test.info().project.name === "desktop")
    expect(Math.abs(recovery.height - baseline.height)).toBeLessThanOrEqual(2);
  await captureAccessThemes(page, "recuperacion");
  await page
    .getByRole("button", { name: "Solicitar enlace", exact: true })
    .click();
  await expect(page.getByRole("alert")).toBeVisible();
  await noOverflow(page);
  await page.screenshot({
    path: test.info().outputPath("bigic-recuperacion-error.png"),
    fullPage: true,
  });

  await page
    .getByRole("link", { name: "Volver al acceso", exact: true })
    .click();
  await page
    .getByRole("link", { name: "Activar mi cuenta", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Crear tu acceso", exact: true }),
  ).toBeVisible();
  const invitation = await geometry(page);
  expect(
    Math.abs((await anchor(page, "heading")).y - headingBaseline.y),
  ).toBeLessThanOrEqual(2);
  expect(Math.abs(invitation.y - baseline.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(invitation.x - baseline.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(invitation.width - baseline.width)).toBeLessThanOrEqual(2);
  if (test.info().project.name === "desktop")
    expect(Math.abs(invitation.height - baseline.height)).toBeLessThanOrEqual(
      2,
    );
  await noOverflow(page);
  await page.screenshot({
    path: test.info().outputPath("bigic-crear-acceso.png"),
    fullPage: true,
  });
  await captureAccessThemes(page, "crear-acceso");
  // Presentación de activación con enlace sintético inválido, sin enviar el formulario.
  await page.goto("/invitations/accept#token=invalid-wallpaper-preview");
  await expect.poll(() => new URL(page.url()).hash).toBe("");
  await expect(
    page.getByRole("button", { name: "Activar cuenta", exact: true }),
  ).toBeVisible();
  await captureAccessThemes(page, "activacion");
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/login");
  await expect(
    page.getByRole("heading", { name: "Inicia sesión", exact: true }),
  ).toBeVisible();
  await captureAccessThemes(page, "login-320");
});

test("PA-ACC-010 BIGIC acceso etiquetas teclado y reflow equivalente a zoom 200", async ({
  page,
}, info) => {
  const viewport = page.viewportSize()!;
  // Mitad del viewport CSS: comprueba reflow equivalente; no certifica zoom del navegador.
  await page.setViewportSize({
    width: Math.floor(viewport.width / 2),
    height: Math.floor(viewport.height / 2),
  });
  await page.goto("/login");
  const email = page.getByLabel("Correo", { exact: true });
  const password = page.getByLabel("Contraseña", { exact: true });
  await email.focus();
  await page.keyboard.press("Tab");
  await expect(password).toBeFocused();
  await page.keyboard.press("Tab");
  const toggle = page.getByRole("button", {
    name: "Mostrar contraseña",
    exact: true,
  });
  await expect(toggle).toBeFocused();
  await page.keyboard.press("Space");
  await expect(password).toHaveAttribute("type", "text");
  await page.keyboard.press("Space");
  await expect(password).toHaveAttribute("type", "password");
  for (const route of ["/login", "/password-reset", "/create-access"]) {
    await page.goto(route);
    await expect(page.locator(".access-panel")).toBeVisible();
    await noOverflow(page);
  }
  await page.screenshot({
    path: info.outputPath("bigic-reflow-200.png"),
    fullPage: true,
  });
});
