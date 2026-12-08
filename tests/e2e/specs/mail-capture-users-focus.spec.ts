import { test, expect } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { randomUUID, randomBytes } from "node:crypto";
import { fillSecret, openLink } from "../sensitive";

const file = process.env.INC001_FIXTURES;
const fixture =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
test.skip(
  !fixture?.team_profiles ||
    !process.env.INC001_BASE_URL ||
    !process.env.INC001_MAILPIT_URL,
  "Requiere aceptación capture, Mailpit local y cohorte propia",
);

test("Correo capture invitacion activacion y Usuarios centrados", async ({
  page,
  browser,
}, info) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(10_000);
  const mailpit = process.env.INC001_MAILPIT_URL!;
  const mailOrigin = new URL(mailpit);
  expect(mailOrigin.protocol).toBe("http:");
  expect(["localhost", "127.0.0.1"]).toContain(mailOrigin.hostname);
  const admin = fixture.team_profiles.admin;
  await page.goto("/login");
  await page.getByLabel("Correo", { exact: true }).fill(admin.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    admin.password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
  await page.goto("/users");
  await page
    .locator("summary")
    .filter({ hasText: /^Invitar usuario$/ })
    .click();
  const form = page.locator("form").filter({
    has: page.getByRole("button", { name: "Enviar invitación", exact: true }),
  });
  await form.getByLabel("Nombres", { exact: true }).fill("Invitada QA");
  await form
    .getByLabel("Apellidos", { exact: true })
    .fill(`Correo ${fixture.run_id.slice(0, 8)}`);
  const field = form.getByLabel(/Correo de prueba|Correo electrónico/);
  const unique = randomUUID();
  const flowOnly = process.env.INC001_MAIL_FLOW_ONLY === "1";
  if (!flowOnly) {
    await field.fill(`qa-rechazo-${unique}@example.invalid`);
    const rejected = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/v1/users" &&
        response.request().method() === "POST",
    );
    await form
      .getByRole("button", { name: "Enviar invitación", exact: true })
      .click();
    expect((await rejected).status()).toBe(400);
    await expect(field).toHaveAttribute("aria-invalid", "true");
    const linkedError = await field.evaluate((element) => {
      const ids = (element.getAttribute("aria-describedby") ?? "").split(/\s+/);
      return ids.some((id) => {
        const node = document.getElementById(id);
        return (
          !!node?.textContent?.trim() &&
          (node.classList.contains("field-error") ||
            node.getAttribute("role") === "alert")
        );
      });
    });
    expect(linkedError).toBe(true);
    await form.screenshot({
      path: info.outputPath("correo-no-test-error-campo.png"),
      animations: "disabled",
    });
  }
  const email = `qa-correo-${unique}@acceptance.test`;
  await field.fill(email);
  const created = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/users" &&
      response.request().method() === "POST",
  );
  await form
    .getByRole("button", { name: "Enviar invitación", exact: true })
    .click();
  const response = await created;
  expect(response.status()).toBe(201);
  const account = await response.json();
  expect(account.status).toBe("pending");
  let invitationUrl = "";
  await expect
    .poll(
      async () => {
        const result = await page.request.get(
          `${mailpit}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`,
        );
        if (!result.ok()) return false;
        for (const message of (await result.json()).messages ?? []) {
          const detail = await (
            await page.request.get(`${mailpit}/api/v1/message/${message.ID}`)
          ).json();
          const text: string = detail.Text ?? "";
          const match = text.match(
            /https?:\/\/[^\s<>"']+\/invitations\/accept#token=[^\s<>"']+/,
          );
          if (match) {
            invitationUrl = match[0];
            return true;
          }
        }
        return false;
      },
      { timeout: 20_000, intervals: [500, 1000] },
    )
    .toBe(true);
  const administrative = async () => {
    await page.goto("/users");
    await page
      .getByLabel("Buscar nombre o correo", { exact: true })
      .fill(email);
    const listed = page.waitForResponse((result) => {
      const url = new URL(result.url());
      return (
        url.pathname === "/api/v1/users" &&
        url.searchParams.get("search") === email
      );
    });
    await page.getByRole("button", { name: "Buscar", exact: true }).click();
    expect((await listed).status()).toBe(200);
    await page
      .locator("tbody tr")
      .filter({ hasText: email })
      .getByRole("button", { name: /^Ver detalle de / })
      .click();
    return page.getByRole("dialog", {
      name: "Detalle de usuario",
      exact: true,
    });
  };
  const pending = await administrative();
  await expect(pending).toContainText("Pendiente de aceptación");
  await expect(pending).toContainText("Capturado en buzón de pruebas");
  await expect(pending).toContainText("Este estado no acredita");
  await pending.screenshot({
    path: info.outputPath("invitacion-capturada-pendiente.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");

  // Tokens/mail bodies remain in memory only; trace/video/automatic screenshots are disabled.
  const context = await browser.newContext({
    baseURL: process.env.INC001_BASE_URL,
  });
  const activation = await context.newPage();
  try {
    const token = new URLSearchParams(new URL(invitationUrl).hash.slice(1)).get(
      "token",
    )!;
    await openLink(activation, invitationUrl);
    await expect(
      activation.getByRole("button", { name: "Activar cuenta", exact: true }),
    ).toBeVisible();
    expect(await activation.evaluate(() => location.hash.length === 0)).toBe(
      true,
    );
    const password = randomBytes(30).toString("base64url");
    await fillSecret(
      activation.getByLabel("Nueva contraseña", { exact: true }),
      password,
    );
    await fillSecret(
      activation.getByLabel("Confirmar nueva contraseña", { exact: true }),
      password,
    );
    const accepted = activation.waitForResponse(
      (result) =>
        new URL(result.url()).pathname === "/api/v1/auth/invitations/accept" &&
        result.request().method() === "POST",
    );
    await activation
      .getByRole("button", { name: "Activar cuenta", exact: true })
      .click();
    expect((await accepted).status()).toBe(204);
    await expect(
      activation.getByRole("button", { name: "Entrar", exact: true }),
    ).toBeVisible();
    await activation.screenshot({
      path: info.outputPath("activacion-completada-sin-token.png"),
      mask: [activation.locator('input[type="password"]')],
      animations: "disabled",
    });
    const csrf = await (await context.request.get("/api/v1/auth/csrf")).json();
    const reused = await context.request.post(
      "/api/v1/auth/invitations/accept",
      {
        data: { token, new_password: password, new_password_confirm: password },
        headers: { "X-CSRFToken": csrf.csrf_token },
      },
    );
    expect(reused.status()).toBe(400);
  } finally {
    await context.close();
  }
  const active = await administrative();
  await expect(active).toContainText(
    "Invitación activada con aceptación registrada",
  );
  await active.screenshot({
    path: info.outputPath("invitacion-aceptacion-registrada.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  if (flowOnly) return;
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
    for (const theme of ["light", "dark"]) {
      const toggle = page.getByRole("button", {
        name: /^Activar tema (claro|oscuro)$/,
      });
      await expect(toggle).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== theme)
        await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.goto("/users");
      await page
        .getByLabel("Buscar nombre o correo", { exact: true })
        .fill(`qa-team-${fixture.run_id}`);
      const listed = page.waitForResponse((result) => {
        const url = new URL(result.url());
        return (
          url.pathname === "/api/v1/users" &&
          url.searchParams.get("search") === `qa-team-${fixture.run_id}`
        );
      });
      await page.getByRole("button", { name: "Buscar", exact: true }).click();
      expect((await listed).status()).toBe(200);
      const table = page.getByRole("table", {
        name: "Usuarios autorizados",
        exact: true,
      });
      await expect(table.locator("tbody tr").first()).toBeVisible();
      const align = await table
        .locator("th,td")
        .evaluateAll((cells) =>
          cells
            .filter((cell) => !cell.hasAttribute("hidden"))
            .map((cell) => getComputedStyle(cell).textAlign),
        );
      expect(align.every((value) => value === "center")).toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      const scroll = page.locator(".accounts-table-scroll");
      await scroll.evaluate((element) => {
        element.scrollLeft = 0;
      });
      await scroll.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath(`usuarios-${width}-${theme}-identidad.png`),
        animations: "disabled",
      });
      await scroll.evaluate((element) => {
        element.scrollLeft = element.scrollWidth;
      });
      const actions = table.locator(".account-row-actions").first();
      expect(
        await actions.evaluate(
          (element) => getComputedStyle(element).justifyContent,
        ),
      ).toBe("center");
      await page.screenshot({
        path: info.outputPath(`usuarios-${width}-${theme}-acciones.png`),
        animations: "disabled",
      });
    }
  }
});
