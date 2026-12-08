import { test, expect, type Page, type Route } from "@playwright/test";

test("Mobile access motion: visible brand finite, validation and reduced motion", async ({
  page,
}) => {
  const unexpected = await mocked(page, async () => false);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  for (const route of ["login", "password-reset", "create-access"]) {
    await page.goto(`/${route}`);
    await expect(page.locator("form")).toBeVisible();
    const brand = page.locator(".access-panel-brand .bigic-symbol");
    expect(
      await brand.evaluate((el) => getComputedStyle(el).animationName),
    ).toBe("access-core-float");
    expect(
      await brand.evaluate(
        (el) => getComputedStyle(el).animationIterationCount,
      ),
    ).toBe("2");
    await page.locator('form button[type="submit"]').click();
    await expect(page.locator(".field-error").first()).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.locator('form button[type="submit"]').scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath(`${route}-mobile-errors.png`),
      fullPage: true,
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(
      await brand.evaluate((el) => getComputedStyle(el).animationName),
    ).toBe("none");
    await page.emulateMedia({ reducedMotion: "no-preference" });
  }
  expect(unexpected).toEqual([]);
});

test("Auth balance: centered credentials and desktop request errors fit", async ({
  page,
}) => {
  const unexpected = await mocked(page, async () => false);
  for (const route of ["login", "password-reset"]) {
    await page.setViewportSize({ width: 1440, height: 920 });
    await page.goto(`/${route}`);
    await expect(page.locator("form")).toBeVisible();
    if (route === "password-reset") {
      await expect(
        page.getByRole("heading", { name: "Recupera tu contraseña" }),
      ).toBeVisible();
      await expect(
        page.getByText(
          "Escribe el correo de tu cuenta. Te enviaremos un enlace para crear una nueva contraseña.",
        ),
      ).toBeVisible();
    }
    const offset = await page.evaluate(() => {
      const panel = document
        .querySelector(".access-panel")!
        .getBoundingClientRect();
      const column = document
        .querySelector(".access-form-column")!
        .getBoundingClientRect();
      return Math.abs(
        (panel.top + panel.bottom - column.top - column.bottom) / 2,
      );
    });
    expect(offset).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: test.info().outputPath(`${route}-centered.png`),
      fullPage: true,
    });
  }
  for (const viewport of [
    { width: 1920, height: 950 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/create-access");
    await expect(page.locator('form button[type="submit"]')).toBeEnabled();
    const centeredOffset = () =>
      page.evaluate(() => {
        const panel = document
          .querySelector(".access-panel")!
          .getBoundingClientRect();
        const column = document
          .querySelector(".access-form-column")!
          .getBoundingClientRect();
        return Math.abs(
          (panel.top + panel.bottom - column.top - column.bottom) / 2,
        );
      });
    expect(await centeredOffset()).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: test.info().outputPath(`request-centered-${viewport.width}.png`),
      fullPage: true,
    });
    await page.locator('form button[type="submit"]').click();
    await expect(page.locator(".field-error").first()).toBeVisible();
    expect(await centeredOffset()).toBeLessThanOrEqual(1);
    const height = await page.evaluate(() => ({
      document: document.documentElement.scrollHeight,
      viewport: innerHeight,
      card: document.querySelector(".access-grid")!.getBoundingClientRect()
        .height,
      panel: document.querySelector(".access-panel")!.getBoundingClientRect()
        .height,
    }));
    expect(
      height.document,
      JSON.stringify({ viewport, height }),
    ).toBeLessThanOrEqual(height.viewport);
    await expect(page.locator(".access-back-link")).toBeInViewport();
    await page.screenshot({
      path: test.info().outputPath(`request-fit-${viewport.width}.png`),
      fullPage: true,
    });
  }
  expect(unexpected).toEqual([]);
});

test("Login contrast and request errors preserve the complete card", async ({
  page,
}) => {
  const unexpected = await mocked(page, async () => false);
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.goto("/login");
  for (const dark of [false, true]) {
    await theme(page, dark);
    await page
      .getByLabel("Correo", { exact: true })
      .fill("visual@example.test");
    await page
      .getByLabel("Contraseña", { exact: true })
      .fill("synthetic-visual-only");
    const colors = await page
      .locator('input[name="email"]')
      .evaluate((input) => ({
        input: getComputedStyle(input).backgroundColor,
        form: getComputedStyle(input.closest("form")!).backgroundColor,
      }));
    expect(colors.input).not.toBe(colors.form);
    const gap = await page.evaluate(
      () =>
        document.querySelector(".access-heading")!.getBoundingClientRect().top -
        document.querySelector(".access-panel-brand")!.getBoundingClientRect()
          .bottom,
    );
    expect(gap).toBeGreaterThanOrEqual(24);
    expect(gap).toBeLessThanOrEqual(40);
    await page.screenshot({
      path: test
        .info()
        .outputPath(`login-filled-${dark ? "dark" : "light"}.png`),
      fullPage: true,
    });
  }
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 920 });
    await page.goto("/create-access");
    await theme(page, false);
    await page.locator('form button[type="submit"]').click();
    await expect(page.locator(".field-error").first()).toBeVisible();
    const geometry = await page.evaluate(() => {
      const column = document.querySelector(".access-form-column")!;
      const card = document
        .querySelector(".access-grid")!
        .getBoundingClientRect();
      const controls = [
        ...column.querySelectorAll(
          "input, textarea, button, .access-back-link, [role=alert]",
        ),
      ].filter((el) => el.checkVisibility());
      return {
        nestedScroll: column.scrollHeight > column.clientHeight + 1,
        clipped: controls.some((el) => {
          const box = el.getBoundingClientRect();
          return (
            box.bottom > card.bottom - 8 ||
            box.left < card.left ||
            box.right > card.right
          );
        }),
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    expect(geometry).toEqual({
      nestedScroll: false,
      clipped: false,
      horizontalOverflow: false,
    });
    await page.screenshot({
      path: test.info().outputPath(`request-errors-${width}.png`),
      fullPage: true,
    });
  }
  expect(unexpected).toEqual([]);
});

test("Motion en las tres pantallas respeta movimiento reducido", async ({
  page,
}) => {
  const unexpected = await mocked(page, async () => false);
  for (const route of ["login", "password-reset", "create-access"]) {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(`/${route}`);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.getAnimations().filter((a) => a.playState === "running")
              .length,
        ),
      )
      .toBeGreaterThan(0);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.getAnimations().filter((a) => a.playState === "running")
              .length,
        ),
      )
      .toBe(0);
  }
  expect(unexpected).toEqual([]);
});

for (const route of ["login", "password-reset", "create-access"]) {
  test(`Presentation gate ${route}: themes, errors, narrow viewport and text enlargement`, async ({
    page,
  }) => {
    test.setTimeout(60000);
    const unexpected = await mocked(page, async () => false);
    for (const width of [1440, 720, 320]) {
      await page.setViewportSize({ width, height: width === 720 ? 450 : 900 });
      for (const dark of [false, true]) {
        await page.goto(`/${route}`);
        await theme(page, dark);
        await page.locator('form button[type="submit"]').click();
        await expect(
          page.locator('[aria-invalid="true"]').first(),
        ).toBeVisible();
        await expect(page.locator(".access-panel")).toBeVisible();
        // Vertical scrolling is expected for long forms; controls must remain reachable.
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        const submit = page.locator('form button[type="submit"]');
        await submit.scrollIntoViewIfNeeded();
        await submit.focus();
        await expect(submit).toBeFocused();
        await page.screenshot({
          path: test
            .info()
            .outputPath(
              `${route}-${width}-${dark ? "dark" : "light"}-errors.png`,
            ),
          fullPage: true,
        });
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/${route}`);
    await page.addStyleTag({ content: ".access-panel { font-size: 200%; }" });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(unexpected).toEqual([]);
  });
}

// Every API call is fulfilled in memory; only explicitly selected local assets
// can reach the preview server or the published demo.
async function mocked(
  page: Page,
  handler: (route: Route, path: string) => Promise<boolean>,
) {
  expect(["http://127.0.0.1:15177", "http://localhost:15173"]).toContain(
    process.env.INC001_BASE_URL,
  );
  expect(["desktop", "mobile"]).toContain(test.info().project.name);
  expect(test.info().project.use.trace).toBe("off");
  const unexpected: string[] = [];
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const origin = process.env.INC001_BASE_URL ?? "http://127.0.0.1:15177";
    if (
      !["http://127.0.0.1:15177", "http://localhost:15173"].includes(origin) ||
      url.origin !== origin
    )
      return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (await handler(route, url.pathname)) return;
    if (url.pathname === "/api/v1/auth/csrf")
      return route.fulfill({ json: { csrf_token: "qa-mock-csrf-only" } });
    if (url.pathname === "/api/v1/auth/me")
      return route.fulfill({
        status: 403,
        json: { code: "not_authenticated" },
      });
    if (url.pathname === "/api/v1/auth/access-request-options")
      return route.fulfill({
        json: {
          areas: [
            { code: "COM", name: "Comercial" },
            { code: "STC", name: "Soporte" },
          ],
        },
      });
    unexpected.push(url.pathname);
    await route.fulfill({ status: 503, json: { code: "service_unavailable" } });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  return unexpected;
}

async function theme(page: Page, dark: boolean) {
  const desired = dark ? "dark" : "light";
  if ((await page.locator("html").getAttribute("data-theme")) !== desired)
    await page
      .getByRole("button", {
        name: dark ? "Activar tema oscuro" : "Activar tema claro",
        exact: true,
      })
      .click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", desired);
}

async function contained(page: Page, state: string) {
  const result = await page.locator(".access-panel").evaluate((panel) => {
    const p = panel.getBoundingClientRect();
    const outside = [
      ...panel.querySelectorAll(
        "label,input,textarea,button,[role=alert],[role=status]",
      ),
    ]
      .filter((el) => {
        if (!el.checkVisibility()) return false;
        const r = el.getBoundingClientRect();
        return (
          r.width > 0 &&
          r.height > 0 &&
          (r.left < p.left - 1 ||
            r.right > p.right + 1 ||
            r.top < p.top - 1 ||
            r.bottom > p.bottom + 1)
        );
      })
      .map((el) => el.tagName);
    return {
      outside,
      overflow: document.documentElement.scrollWidth > innerWidth,
      runningAnimations: document
        .getAnimations()
        .filter((a) => a.playState === "running").length,
    };
  });
  expect(result.outside, state).toEqual([]);
  expect(result.overflow, state).toBe(false);
  expect(result.runningAnimations, state).toBe(0);
  await test.info().attach(state, {
    body: JSON.stringify(result),
    contentType: "application/json",
  });
}

test("Auth focus login390dark validation pending error keyboard mocked", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const unexpected = await mocked(page, async (route, path) => {
    if (path !== "/api/v1/auth/login") return false;
    calls++;
    if (calls === 1) await gate;
    await route.fulfill({
      status: calls === 1 ? 503 : 403,
      json: {
        code: calls === 1 ? "service_unavailable" : "invalid_credentials",
      },
    });
    return true;
  });
  await page.goto("/login");
  await theme(page, true);
  const form = page.locator("form.access-form");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(form.locator(':scope > div[tabindex="-1"]')).toBeFocused();
  expect(calls).toBe(0);
  await contained(page, "login-validation");
  await page
    .getByLabel("Correo", { exact: true })
    .fill("qa-mock@acceptance.test");
  await page.getByLabel("Correo", { exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Contraseña", { exact: true })).toBeFocused();
  await page
    .getByLabel("Contraseña", { exact: true })
    .fill("Synthetic-mock-only-42!");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(form).toHaveAttribute("aria-busy", "true");
  await expect(page.getByLabel("Correo", { exact: true })).toBeDisabled();
  expect(calls).toBe(1);
  await contained(page, "login-pending");
  release();
  await expect(form.getByRole("alert")).toBeVisible();
  await expect(form.locator(':scope > div[tabindex="-1"]')).toBeFocused();
  await expect(page.getByLabel("Correo", { exact: true })).toHaveValue(
    "qa-mock@acceptance.test",
  );
  expect(calls).toBe(1);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect.poll(() => calls).toBe(2);
  await expect(form.getByRole("alert")).toBeVisible();
  await contained(page, "login-invalid-credentials");
  await page.screenshot({
    path: test.info().outputPath("login390dark-error.png"),
    fullPage: true,
    mask: [page.locator("input[name=password]")],
  });
  expect(unexpected).toEqual([]);
});

test("Auth focus recovery1024light validation error sent containment mocked", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  let calls = 0;
  const unexpected = await mocked(page, async (route, path) => {
    if (path !== "/api/v1/auth/password-reset/request") return false;
    calls++;
    await route.fulfill({
      status: calls === 1 ? 503 : 202,
      json:
        calls === 1 ? { code: "service_unavailable" } : { status: "accepted" },
    });
    return true;
  });
  await page.goto("/password-reset");
  await theme(page, false);
  const form = page.locator("form.access-form");
  await page
    .getByRole("button", { name: "Solicitar enlace", exact: true })
    .click();
  await expect(form.locator(':scope > div[tabindex="-1"]')).toBeFocused();
  expect(calls).toBe(0);
  await page
    .getByLabel("Correo", { exact: true })
    .fill("qa-recovery@acceptance.test");
  await page
    .getByRole("button", { name: "Solicitar enlace", exact: true })
    .click();
  await expect(form.getByRole("alert")).toBeVisible();
  await expect(form.locator(':scope > div[tabindex="-1"]')).toBeFocused();
  expect(calls).toBe(1);
  await contained(page, "recovery-tablet-error");
  await page
    .getByRole("button", { name: "Solicitar enlace", exact: true })
    .click();
  await expect(page.getByRole("status")).toContainText(
    "Si la cuenta puede recuperar",
  );
  await expect(page.locator("form.access-form")).toHaveCount(0);
  expect(calls).toBe(2);
  await contained(page, "recovery-tablet-sent");
  await page.screenshot({
    path: test.info().outputPath("recovery1024light-sent.png"),
    fullPage: true,
  });
  const back = page.getByRole("link", { name: /Volver al acceso/ });
  await back.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/login$/);
  expect(unexpected).toEqual([]);
});

test("Auth focus request320dark errors preserved retry sent resend mocked", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 844 });
  const payloads: unknown[] = [];
  let resends = 0;
  const unexpected = await mocked(page, async (route, path) => {
    if (path === "/api/v1/auth/access-requests") {
      payloads.push(route.request().postDataJSON());
      await route.fulfill({
        status: payloads.length === 1 ? 503 : 202,
        json:
          payloads.length === 1
            ? { code: "service_unavailable" }
            : { status: "accepted" },
      });
      return true;
    }
    if (path === "/api/v1/auth/access-requests/resend") {
      resends++;
      await route.fulfill({ status: 403, json: { code: "csrf_failed" } });
      return true;
    }
    return false;
  });
  await page.goto("/create-access");
  await theme(page, true);
  const form = page.locator("form.access-request-form");
  await page
    .getByRole("button", { name: "Solicitar acceso", exact: true })
    .click();
  await expect(form.locator(':scope > div[tabindex="-1"]')).toBeFocused();
  expect(payloads).toHaveLength(0);
  await contained(page, "request-mobile-validation");
  await page.getByLabel("Nombres", { exact: true }).fill("Persona QA");
  await page.getByLabel("Apellidos", { exact: true }).fill("Simulada");
  await page
    .getByLabel("Correo electrónico", { exact: true })
    .fill("qa-request@acceptance.test");
  await page
    .getByLabel("¿Para qué necesitas acceso?", { exact: true })
    .fill("Consulta sintética");
  await page.getByRole("checkbox", { name: /COM/ }).check();
  await page
    .getByRole("button", { name: "Solicitar acceso", exact: true })
    .click();
  await expect(form.getByRole("alert")).toBeVisible();
  await expect(form.locator(':scope > div[tabindex="-1"]')).toBeFocused();
  await expect(page.getByLabel("Nombres", { exact: true })).toHaveValue(
    "Persona QA",
  );
  await contained(page, "request-mobile-server-error");
  await page
    .getByRole("button", { name: "Solicitar acceso", exact: true })
    .click();
  await expect(page.getByRole("status")).toContainText("Solicitud recibida");
  expect(payloads).toHaveLength(2);
  expect(payloads[0]).toEqual(payloads[1]);
  await expect(page.locator(".access-result")).toBeFocused();
  await expect(form).toHaveCount(0);
  await contained(page, "request-mobile-sent");
  await page.locator("summary").focus();
  await page.keyboard.press("Enter");
  await page
    .getByRole("button", { name: "Reenviar confirmación", exact: true })
    .click();
  const resend = page.locator(".access-request-resend form");
  await expect(resend.getByRole("alert")).toBeVisible();
  await expect(resend.locator(':scope > div[tabindex="-1"]')).toBeFocused();
  expect(resends).toBe(1);
  await contained(page, "request-mobile-resend-csrf");
  await page.screenshot({
    path: test.info().outputPath("request320dark-resend-error.png"),
    fullPage: true,
  });
  expect(unexpected).toEqual([]);
});
