import { test, expect, type Locator } from "@playwright/test";
import { readFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { fillSecret, openLink } from "../sensitive";

test("Politica contrasena tres formularios y aviso invitacion UI simulado", async ({
  page,
  context,
}, info) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(10_000);
  const visualOnly = process.env.INC001_PASSWORD_PHASE === "visual-final";
  const fixture = JSON.parse(
    readFileSync(process.env.INC001_FIXTURES!, "utf8"),
  );
  const response = await page.request.get("/api/v1/auth/csrf");
  expect(response.status()).toBe(200);
  const publicDescriptor = await response.json();
  expect(publicDescriptor.password_policy).toEqual({
    min_length: 15,
    max_length: 128,
    required_classes: ["uppercase", "digit", "special"],
  });

  let policyMode: "real" | "loading" | "error" = "real";
  let releasePolicy: (() => void) | undefined;
  let prohibitedPosts = 0;
  await page.route("**/api/v1/auth/csrf", async (route) => {
    if (policyMode === "loading")
      await new Promise<void>((resolve) => {
        releasePolicy = resolve;
      });
    if (policyMode === "error")
      return route.fulfill({
        status: 503,
        json: { message: "Fallo sintético de carga" },
      });
    return route.continue();
  });
  await page.route(
    /\/api\/v1\/(auth\/(invitations\/accept|password-reset\/confirm|password-change))/,
    async (route) => {
      if (route.request().method() === "POST") {
        prohibitedPosts++;
        return route.fulfill({
          status: 400,
          json: { message: "Mutación bloqueada por QA" },
        });
      }
      return route.continue();
    },
  );
  const password = `A7!${randomBytes(16).toString("hex")}`;
  const check = page.getByRole("region", {
    name: "Requisitos de la nueva contraseña",
  });
  async function theme(mode: string) {
    const button = page.getByRole("button", {
      name: /^Activar tema (claro|oscuro)$/,
    });
    if ((await page.locator("html").getAttribute("data-theme")) !== mode)
      await button.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
  }
  async function capture(locator: Locator, file: string) {
    await locator.scrollIntoViewIfNeeded();
    await locator.screenshot({
      path: info.outputPath(`${file}.png`),
      animations: "disabled",
    });
  }
  async function verifyForm(flow: string, width: number, mode: string) {
    await expect(check.locator("li")).toHaveCount(5);
    if (visualOnly) {
      await fillSecret(
        page.getByLabel("Nueva contraseña", { exact: true }),
        password,
      );
      await fillSecret(
        page.getByLabel("Confirmar nueva contraseña", { exact: true }),
        password,
      );
      await expect(check.locator("li.is-met")).toHaveCount(5);
      for (const hidden of await check.locator(".sr-only").all()) {
        expect(
          await hidden.evaluate((el) => {
            const box = el.getBoundingClientRect();
            return (
              box.width <= 1 &&
              box.height <= 1 &&
              getComputedStyle(el).position === "absolute"
            );
          }),
        ).toBe(true);
      }
      expect(
        await check.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await capture(check, `${flow}-${width}-${mode}-panel-final`);
      const form = page
        .locator("form")
        .filter({ has: page.getByLabel("Nueva contraseña", { exact: true }) });
      const mask = page.locator('input[type="password"]');
      await form.screenshot({
        path: info.outputPath(`${flow}-${width}-${mode}-formulario-final.png`),
        animations: "disabled",
        mask: [mask],
      });
      await check.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath(`${flow}-${width}-${mode}-contexto-final.png`),
        animations: "disabled",
        mask: [mask],
      });
      return;
    }
    const first = page.getByLabel("Nueva contraseña", { exact: true });
    const confirm = page.getByLabel("Confirmar nueva contraseña", {
      exact: true,
    });
    await fillSecret(first, password);
    await fillSecret(confirm, `${password}x`);
    await expect(check.locator("li.is-met")).toHaveCount(4);
    // Clipboard contains only a newly generated synthetic QA value.
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.evaluate(
      (value) => navigator.clipboard.writeText(value),
      password,
    );
    await confirm.focus();
    await confirm.press("Control+A");
    await confirm.press("Control+V");
    expect(
      await confirm.evaluate((el: HTMLInputElement) => el.value.length),
    ).toBe(password.length);
    await expect(check.locator("li.is-met")).toHaveCount(5);
    const reveal = page
      .getByRole("button", { name: "Mostrar nueva contraseña", exact: true })
      .last();
    await reveal.click();
    await expect(first).toHaveAttribute("type", "text");
    await page
      .getByRole("button", { name: "Ocultar nueva contraseña", exact: true })
      .last()
      .click();
    await expect(first).toHaveAttribute("type", "password");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(await check.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await capture(check, `${flow}-${width}-${mode}-cumplido`);
    if (width === 320 && mode === "light") {
      await fillSecret(confirm, `${password}x`);
      if (flow === "cambio")
        await fillSecret(
          page.getByLabel("Contraseña actual", { exact: true }),
          password,
        );
      await page
        .getByRole("button", {
          name:
            flow === "activar"
              ? "Activar cuenta"
              : flow === "reset"
                ? "Restablecer contraseña"
                : "Cambiar contraseña",
          exact: true,
        })
        .click();
      await expect(page.getByRole("alert")).toContainText("no coinciden");
      expect(prohibitedPosts).toBe(0);
      await capture(check, `${flow}-${width}-${mode}-no-coincide`);
    }
  }
  for (const flow of ["activar", "reset"]) {
    for (const width of [320, 1440])
      for (const mode of ["light", "dark"]) {
        await page.setViewportSize({
          width,
          height: width === 320 ? 844 : 900,
        });
        if (
          !visualOnly &&
          process.env.INC001_PASSWORD_PHASE !== "after-load" &&
          flow === "activar" &&
          width === 320 &&
          mode === "light"
        )
          policyMode = "loading";
        const path =
          flow === "activar"
            ? "/invitations/accept"
            : "/password-reset/confirm";
        await openLink(
          page,
          `${process.env.INC001_BASE_URL}${path}#token=synthetic-invalid-qa`,
        );
        await theme(mode);
        if (policyMode === "loading") {
          await expect(check).toContainText("Cargando requisitos");
          await capture(check, "activar-320-light-cargando");
          policyMode = "error";
          releasePolicy?.();
          await expect(check).toContainText("No pudimos cargar");
          await capture(check, "activar-320-light-error-carga");
          policyMode = "real";
          await page
            .getByRole("button", { name: "Recargar requisitos", exact: true })
            .click();
        }
        await verifyForm(flow, width, mode);
      }
  }
  let allowed = true;
  await page.route("**/api/v1/auth/me", async (route) => {
    const actual = await route.fetch();
    if (!actual.ok()) return route.fulfill({ response: actual });
    const me = await actual.json();
    if (!allowed)
      me.configuration.sections = me.configuration.sections.filter(
        (section: string) => section !== "users",
      );
    return route.fulfill({ response: actual, json: me });
  });
  let notified = visualOnly,
    read = false,
    gets = 0,
    creates = 0,
    marks = 0;
  const notice = {
    id: randomUUID(),
    kind: "invitation.requested",
    title: "Invitación solicitada",
    message:
      "Se registró una solicitud de invitación. Consulta su estado en Usuarios.",
    target_url: "/users",
    created_at: new Date().toISOString(),
    read_at: null as string | null,
    master_context: null,
  };
  await page.route(/\/api\/v1\/notifications(?:\?|\/|$)/, async (route) => {
    const request = route.request();
    if (request.method() === "PATCH") {
      marks++;
      read = true;
      notice.read_at = new Date().toISOString();
      return route.fulfill({ json: { notification: notice, unread_count: 0 } });
    }
    if (request.method() !== "GET")
      return route.fulfill({ status: 400, json: {} });
    gets++;
    const visible =
      notified &&
      !(
        read &&
        new URL(request.url()).searchParams.get("read_status") === "unread"
      );
    return route.fulfill({
      json: {
        count: visible ? 1 : 0,
        unread_count: notified && !read ? 1 : 0,
        next: null,
        previous: null,
        results: visible ? [notice] : [],
      },
    });
  });
  await page.goto("/login");
  await page
    .getByLabel("Correo", { exact: true })
    .fill(fixture.profiles.users_multi.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    fixture.profiles.users_multi.password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
  for (const width of [320, 1440])
    for (const mode of ["light", "dark"]) {
      await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
      await page.goto("/security");
      await theme(mode);
      await verifyForm("cambio", width, mode);
    }
  if (visualOnly) {
    await page.goto("/users");
  } else {
    const existing = await page.request.get(
      `/api/v1/users/${fixture.profiles.reader.id}`,
    );
    expect(existing.status()).toBe(200);
    const template = await existing.json();
    await page.route("**/api/v1/users", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      creates++;
      notified = true;
      return route.fulfill({
        status: 201,
        json: { ...template, id: randomUUID(), status: "pending" },
      });
    });
    await page.goto("/users");
    await page
      .locator("summary")
      .filter({ hasText: /^Invitar usuario$/ })
      .click();
    await page.getByLabel("Nombres", { exact: true }).fill("QA simulada");
    await page.getByLabel("Apellidos", { exact: true }).fill("Sin alta");
    await page
      .getByLabel("Correo electrónico", { exact: true })
      .fill("qa-notice@acceptance.test");
    const before = gets;
    await page
      .getByRole("button", { name: "Enviar invitación", exact: true })
      .click();
    await expect.poll(() => creates).toBe(1);
    await expect.poll(() => gets).toBeGreaterThan(before);
    await expect(page.getByLabel("1 sin leer", { exact: true })).toBeVisible();
  }
  for (const width of [1440, 320])
    for (const mode of ["light", "dark"]) {
      await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
      await theme(mode);
      await page
        .getByRole("button", { name: "Notificaciones", exact: true })
        .click();
      const dialog = page.getByRole("dialog", {
        name: "Notificaciones",
        exact: true,
      });
      await expect(
        dialog.getByText("Invitación solicitada", { exact: true }),
      ).toBeVisible();
      await expect(
        dialog.getByRole("link", { name: "Ver Usuarios", exact: true }),
      ).toHaveAttribute("href", "/users");
      await expect(dialog).not.toContainText("qa-notice@");
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await capture(dialog, `aviso-${width}-${mode}`);
      await dialog
        .getByRole("button", { name: "Cerrar notificaciones", exact: true })
        .click();
    }
  if (visualOnly) {
    expect(creates).toBe(0);
    expect(prohibitedPosts).toBe(0);
    return;
  }
  await page
    .getByRole("button", { name: "Notificaciones", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Marcar como leída", exact: true })
    .click();
  await expect.poll(() => marks).toBe(1);
  await expect(page.getByLabel("1 sin leer", { exact: true })).toHaveCount(0);
  await page
    .getByRole("button", { name: "Cerrar notificaciones", exact: true })
    .click();
  allowed = false;
  read = false;
  await page.goto("/security");
  await page
    .getByRole("button", { name: "Notificaciones", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Notificaciones",
    exact: true,
  });
  await expect(
    dialog.getByText("Invitación solicitada", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: "Ver Usuarios", exact: true }),
  ).toHaveCount(0);
  await capture(dialog, "aviso-320-dark-sin-CTA-Me-simulado");
  expect(prohibitedPosts).toBe(0);
  expect(creates).toBe(1);
});
