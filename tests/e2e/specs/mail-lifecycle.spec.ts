import {
  test,
  expect,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID, randomBytes } from "node:crypto";
import { createAppContext, fillSecret, openLink } from "../sensitive";

const fixturePath =
  process.env.INC001_FIXTURES || resolve(".fixtures/accounts.json");
const fixture = existsSync(fixturePath)
  ? JSON.parse(readFileSync(fixturePath, "utf8"))
  : undefined;
const mailpit = process.env.INC001_MAILPIT_URL;
test.skip(
  !process.env.INC001_BASE_URL || !fixture || !mailpit,
  "Entorno de aceptación, fixtures y Mailpit propios requeridos",
);
if (mailpit) {
  const u = new URL(mailpit);
  if (
    u.protocol !== "http:" ||
    !["127.0.0.1", "localhost"].includes(u.hostname)
  )
    throw new Error("Solo Mailpit local");
}

async function post(request: APIRequestContext, path: string, data: unknown) {
  const response = await request.get("/api/v1/auth/csrf");
  const { csrf_token } = await response.json();
  try {
    return await request.post("/api/v1" + path, {
      data,
      headers: { "X-CSRFToken": csrf_token },
    });
  } catch {
    throw new Error(
      "Solicitud de acceso fallida; cuerpo, cookies y tokens omitidos.",
    );
  }
}

async function mailLink(
  request: APIRequestContext,
  email: string,
  route: string,
): Promise<string> {
  let result = "";
  await expect
    .poll(
      async () => {
        const response = await request.get(
          `${mailpit}/api/v1/search?query=${encodeURIComponent("to:" + email)}`,
        );
        if (!response.ok()) return false;
        const inbox = await response.json();
        for (const message of inbox.messages ?? []) {
          const detail = await (
            await request.get(`${mailpit}/api/v1/message/${message.ID}`)
          ).json();
          const text = detail.Text ?? "";
          const match = text.match(/https?:\/\/[^\s]+#token=[^\s]+/);
          if (match && match[0].includes(route)) {
            result = match[0];
            return true;
          }
        }
        return false;
      },
      { timeout: 20_000, intervals: [250, 500, 1000] },
    )
    .toBe(true);
  // No incluir enlaces en aserciones, artefactos ni mensajes de error.
  return result;
}

async function login(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByRole("textbox", { name: "Correo", exact: true }).fill(email);
  await fillSecret(page.getByLabel("Contraseña", { exact: true }), password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
  await page.goto("/profile");
  await expect(
    page.getByRole("heading", { name: "Mi perfil", exact: true }),
  ).toBeVisible();
}

test("PA-ACC-003 PA-ACC-004 PA-ACC-005 VT-ARQ-003 invitación y reset con SMTP real y dos sesiones", async ({
  browser,
  request,
}) => {
  test.setTimeout(60_000);
  const adminContext = await createAppContext(browser);
  const first = await createAppContext(browser);
  const second = await createAppContext(browser);
  try {
    const admin = await adminContext.newPage();
    await login(
      admin,
      fixture.profiles.admin_mail.email,
      fixture.profiles.admin_mail.password,
    );
    const email = `security-mail-${randomUUID()}@acceptance.test`;
    const created = await post(adminContext.request, "/users", {
      email,
      display_name: "Invitado browser sintético",
      scope_id: fixture.scopes[0],
    });
    expect(created.status()).toBe(201);
    const account = await created.json();
    expect(account.status).toBe("pending");
    const invite = await mailLink(request, email, "/invitations/accept");
    const a = await first.newPage();
    await openLink(a, invite);
    await expect.poll(() => new URL(a.url()).hash).toBe("");
    const password = randomBytes(32).toString("base64url");
    await fillSecret(
      a.getByLabel("Nueva contraseña", { exact: true }),
      password,
    );
    await fillSecret(
      a.getByLabel("Confirmar nueva contraseña", { exact: true }),
      password,
    );
    await a
      .getByRole("button", { name: "Activar cuenta", exact: true })
      .click();
    await expect(
      a.getByRole("heading", { name: "Inicia sesión" }),
    ).toBeVisible();
    await login(a, email, password);
    const b = await second.newPage();
    await login(b, email, password);
    const reset = await post(
      adminContext.request,
      "/auth/password-reset/request",
      { email },
    );
    expect(reset.status()).toBe(202);
    const resetLink = await mailLink(request, email, "/password-reset/confirm");
    // Se usa un contexto sin sesión para consumir recuperación.
    const anonymous = await createAppContext(browser);
    try {
      const confirm = await anonymous.newPage();
      await openLink(confirm, resetLink);
      await expect.poll(() => new URL(confirm.url()).hash).toBe("");
      const newPassword = randomBytes(32).toString("base64url");
      await fillSecret(
        confirm.getByLabel("Nueva contraseña", { exact: true }),
        newPassword,
      );
      await fillSecret(
        confirm.getByLabel("Confirmar nueva contraseña", { exact: true }),
        newPassword,
      );
      await confirm
        .getByRole("button", { name: "Restablecer contraseña", exact: true })
        .click();
      await expect(
        confirm.getByRole("heading", { name: "Inicia sesión" }),
      ).toBeVisible();
      expect((await first.request.get("/api/v1/auth/me")).status()).toBe(403);
      expect((await second.request.get("/api/v1/auth/me")).status()).toBe(403);
      const token = new URLSearchParams(new URL(resetLink).hash.slice(1)).get(
        "token",
      );
      const reuse = await post(
        anonymous.request,
        "/auth/password-reset/confirm",
        {
          token,
          new_password: newPassword,
          new_password_confirm: newPassword,
        },
      );
      expect(reuse.status()).toBe(400);
      expect((await reuse.json()).code).toBe("invalid_link");
      await login(confirm, email, newPassword);
      const profile = await (
        await anonymous.request.get("/api/v1/auth/me")
      ).json();
      expect(profile.user.id).toBe(account.id);
      expect(profile.capabilities).toEqual([]);
      await login(b, email, newPassword);
      const changedPassword = randomBytes(32).toString("base64url");
      await fillSecret(
        confirm.getByLabel("Contraseña actual", { exact: true }),
        newPassword,
      );
      await fillSecret(
        confirm.getByLabel("Nueva contraseña", { exact: true }),
        changedPassword,
      );
      await fillSecret(
        confirm.getByLabel("Confirmar nueva contraseña", { exact: true }),
        changedPassword,
      );
      await confirm
        .getByRole("button", { name: "Cambiar contraseña", exact: true })
        .click();
      await expect(
        confirm.getByRole("heading", { name: "Inicia sesión" }),
      ).toBeVisible();
      expect((await anonymous.request.get("/api/v1/auth/me")).status()).toBe(
        403,
      );
      expect((await second.request.get("/api/v1/auth/me")).status()).toBe(403);
      await login(confirm, email, changedPassword);
      expect(
        (await (await anonymous.request.get("/api/v1/auth/me")).json()).user.id,
      ).toBe(account.id);
    } finally {
      await anonymous.close();
    }
  } finally {
    await adminContext.close();
    await first.close();
    await second.close();
  }
});
