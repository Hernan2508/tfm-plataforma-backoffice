// Recorrido de integración sobre proyecto de aceptación, sin snapshots ni trazas.
import { readFileSync } from "node:fs";
import { randomUUID, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const require = createRequire(
  new URL("../tests/e2e/package.json", import.meta.url),
);
const { chromium, request } = require("@playwright/test");
const root = fileURLToPath(new URL("../", import.meta.url));
const base = "http://localhost:15174",
  mailBase = "http://127.0.0.1:18026";
const credentials = Object.fromEntries(
  readFileSync(new URL("../.env.bootstrap.acceptance", import.meta.url), "utf8")
    .trim()
    .split(/\r?\n/)
    .map((line) => {
      const i = line.indexOf("=");
      return [line.slice(0, i), line.slice(i + 1)];
    }),
);
const spec = JSON.parse(
  readFileSync(
    new URL("../contracts/access.openapi.json", import.meta.url),
    "utf8",
  ),
);
const records = [],
  pending = new Set(),
  covered = new Set(),
  mailSeen = new Set();
class SafeSmokeError extends Error {}
const invariant = (condition, label) => {
  if (!condition) throw new SafeSmokeError(label);
};
const template = (path) =>
  Object.keys(spec.paths).find((key) =>
    new RegExp("^" + key.replace(/\{id\}/g, "[^/]+") + "$").test(path),
  );
function remember(method, path, status, body) {
  const route = template(path);
  if (!route || !spec.paths[route][method]) return;
  records.push({ method, path: route, status, body });
  if (status >= 200 && status < 300)
    covered.add(spec.paths[route][method].operationId);
}
function watch(page) {
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.origin !== base || !url.pathname.startsWith("/api/v1/")) return;
    const method = response.request().method().toLowerCase();
    const job = (async () => {
      const body = response.status() === 204 ? null : await response.json();
      remember(method, url.pathname.slice(7), response.status(), body);
    })();
    pending.add(job);
    job.finally(() => pending.delete(job)).catch(() => {});
  });
}
async function call(client, method, path, data, status = 200, code) {
  let csrf;
  if (method !== "get") {
    const response = await client.get(base + "/api/v1/auth/csrf");
    invariant(response.status() === 200, "CSRF no disponible");
    csrf = (await response.json()).csrf_token;
  }
  const response = await client.fetch(base + "/api/v1" + path, {
    method: method.toUpperCase(),
    data,
    headers: { Origin: base, ...(csrf ? { "X-CSRFToken": csrf } : {}) },
  });
  const body = response.status() === 204 ? null : await response.json();
  remember(method, path.split("?")[0], response.status(), body);
  invariant(
    response.status() === status,
    `Estado inesperado: ${method} ${template(path.split("?")[0])} (${response.status()})`,
  );
  if (code) invariant(body?.code === code, "Código de error inesperado");
  return body;
}
async function mailLink(email) {
  for (let i = 0; i < 60; i++) {
    const response = await fetch(mailBase + "/api/v1/messages");
    invariant(response.ok, "Capturador no disponible");
    const list = await response.json();
    const message = list.messages.find(
      (m) =>
        !mailSeen.has(m.ID) &&
        m.To.some((address) => address.Address === email),
    );
    if (message) {
      const detail = await (
        await fetch(mailBase + "/api/v1/message/" + message.ID)
      ).json();
      const match = detail.Text.match(
        /http:\/\/localhost:15174\/(?:invitations\/accept|password-reset\/confirm)#token=[A-Za-z0-9_%.-]+/,
      );
      mailSeen.add(message.ID);
      if (match) return match[0];
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Correo esperado no capturado por el trabajador");
}
async function login(page, email, password) {
  await page.goto(base + "/login");
  await page.getByLabel("Correo", { exact: true }).fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.getByRole("heading", { name: "Mi perfil", exact: true }).waitFor();
}
async function setLinkPassword(page, url, password, button) {
  await page.goto(url);
  await page.locator('input[name="new_password"]').fill(password);
  await page.locator('input[name="new_password_confirm"]').fill(password);
  invariant(new URL(page.url()).hash === "", "Fragmento no retirado");
  await page.getByRole("button", { name: button, exact: true }).click();
  await page
    .getByRole("heading", { name: "Inicia sesión", exact: true })
    .waitFor();
}
const browser = await chromium.launch({ headless: true });
const contexts = [];
try {
  const adminContext = await browser.newContext({ baseURL: base });
  contexts.push(adminContext);
  const adminPage = await adminContext.newPage();
  watch(adminPage);
  await login(
    adminPage,
    credentials.BOOTSTRAP_EMAIL,
    credentials.TFM_BOOTSTRAP_PASSWORD,
  );
  const admin = adminContext.request,
    me = await call(admin, "get", "/auth/me");
  const master = (await call(admin, "get", "/masters")).results.find(
    (m) => m.scope_id === me.user.scope_id,
  );
  invariant(master, "Maestra sintética ausente");
  const email =
    "browser-" + randomUUID().replaceAll("-", "") + "@acceptance.test";
  const passwords = [0, 1, 2, 3].map(() =>
    randomBytes(32).toString("base64url"),
  );
  await adminPage.goto(base + "/users");
  await adminPage
    .getByText("Crear cuenta por invitación", { exact: true })
    .click();
  await adminPage
    .getByLabel("Nombre visible", { exact: true })
    .fill("Recorrido sintético navegador");
  await adminPage.getByLabel("Correo de prueba", { exact: true }).fill(email);
  await adminPage
    .locator('details select[name="scope_id"]')
    .selectOption(me.user.scope_id);
  await adminPage
    .getByRole("button", { name: "Crear cuenta", exact: true })
    .click();
  await adminPage.getByText(/Cuenta creada\./).waitFor();
  const account = (
    await call(admin, "get", "/users?search=" + encodeURIComponent(email))
  ).results.find((u) => u.email === email);
  invariant(account?.status === "pending", "Alta no pendiente");
  const firstLink = await mailLink(email);
  await call(admin, "post", `/users/${account.id}/invitations/resend`, {
    reason: "Prueba sintética de reemisión",
  });
  const invite = await mailLink(email);
  const anonymous = await request.newContext();
  await call(
    anonymous,
    "post",
    "/auth/invitations/accept",
    {
      token: new URL(firstLink).hash.slice(7),
      new_password: passwords[0],
      new_password_confirm: passwords[0],
    },
    400,
    "invalid_link",
  );
  const userContext = await browser.newContext({ baseURL: base });
  contexts.push(userContext);
  const page = await userContext.newPage();
  watch(page);
  await setLinkPassword(page, invite, passwords[0], "Activar cuenta");
  await login(page, email, passwords[0]);
  const sessionCookie = (await userContext.cookies()).find(
    (c) => c.name === "tfm_sessionid",
  );
  invariant(
    sessionCookie?.httpOnly && sessionCookie.sameSite === "Lax",
    "Cookie de sesión sin protección esperada",
  );
  await call(admin, "get", `/users/${account.id}`);
  await call(admin, "patch", `/users/${account.id}`, {
    display_name: "Recorrido sintético actualizado",
  });
  await call(
    admin,
    "patch",
    `/users/${account.id}`,
    { email: "redirect@acceptance.test" },
    400,
    "validation_error",
  );
  const grant = await call(
    admin,
    "post",
    "/capability-grants",
    {
      user_id: account.id,
      scope_id: me.user.scope_id,
      resource_id: master.id,
      capability: "masters.read",
      delegable: false,
      reason: "Prueba sintética",
    },
    201,
  );
  invariant(
    (await call(userContext.request, "get", "/masters")).results.length === 1,
    "Concesión no aplicada",
  );
  await call(
    userContext.request,
    "get",
    "/users",
    undefined,
    403,
    "permission_denied",
  );
  await call(admin, "get", "/capability-grants");
  await call(
    admin,
    "post",
    `/capability-grants/${grant.id}/revoke`,
    { reason: "Prueba de revocación" },
    204,
  );
  invariant(
    (await call(userContext.request, "get", "/masters")).results.length === 0,
    "Revocación no aplicada",
  );
  await call(userContext.request, "post", "/auth/activity", undefined, 204);
  const secondSession = await request.newContext();
  await call(secondSession, "post", "/auth/login", {
    email,
    password: passwords[0],
  });
  await page.goto(base + "/profile");
  await page
    .getByLabel("Contraseña actual", { exact: true })
    .fill(passwords[0]);
  await page.locator('input[name="new_password"]').fill(passwords[1]);
  await page.locator('input[name="new_password_confirm"]').fill(passwords[1]);
  await page
    .getByRole("button", { name: "Cambiar contraseña", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Inicia sesión", exact: true })
    .waitFor();
  await call(
    secondSession,
    "get",
    "/auth/me",
    undefined,
    403,
    "not_authenticated",
  );
  await login(page, email, passwords[1]);
  await call(anonymous, "post", "/auth/password-reset/request", { email }, 202);
  const reset = await mailLink(email);
  await setLinkPassword(page, reset, passwords[2], "Restablecer contraseña");
  await call(
    anonymous,
    "post",
    "/auth/password-reset/confirm",
    {
      token: new URL(reset).hash.slice(7),
      new_password: passwords[3],
      new_password_confirm: passwords[3],
    },
    400,
    "invalid_link",
  );
  await login(page, email, passwords[2]);
  await call(
    userContext.request,
    "post",
    "/auth/sessions/revoke-all",
    undefined,
    204,
  );
  await call(
    userContext.request,
    "get",
    "/auth/me",
    undefined,
    403,
    "not_authenticated",
  );
  await call(
    admin,
    "post",
    `/users/${account.id}/sessions/revoke-all`,
    { reason: "Prueba administrativa" },
    204,
  );
  await call(admin, "post", `/users/${account.id}/deactivate`, {
    reason: "Prueba sintética",
  });
  await call(
    anonymous,
    "post",
    "/auth/login",
    { email, password: passwords[2] },
    403,
    "authentication_failed",
  );
  await call(anonymous, "post", "/auth/password-reset/request", { email }, 202);
  await call(admin, "post", `/users/${account.id}/reactivate`, {
    reason: "Prueba sintética",
  });
  const reactivation = await mailLink(email);
  await setLinkPassword(page, reactivation, passwords[3], "Activar cuenta");
  invariant(
    (await call(admin, "get", `/users/${account.id}`)).status === "active",
    "Reactivación no activa",
  );
  invariant(
    (await call(admin, "get", "/capability-grants?user_id=" + account.id))
      .results.length === 0,
    "Reactivación restauró capacidades",
  );
  await call(
    userContext.request,
    "get",
    "/auth/me",
    undefined,
    403,
    "not_authenticated",
  );
  await call(admin, "get", "/access-events");
  await call(admin, "post", "/auth/logout", undefined, 204);
  await call(admin, "get", "/auth/me", undefined, 403, "not_authenticated");
  await call(anonymous, "get", "/auth/csrf");
  await Promise.all([...pending]);
  for (const operation of Object.values(spec.paths).flatMap((methods) =>
    Object.values(methods),
  ))
    invariant(
      covered.has(operation.operationId),
      "Operación sin éxito observado: " + operation.operationId,
    );
  await new Promise((resolve, reject) => {
    const child = spawn(
      "docker",
      [
        "run",
        "--rm",
        "-i",
        "--network",
        "none",
        "--entrypoint",
        "python",
        "--mount",
        `type=bind,source=${root}contracts,target=/contracts,readonly`,
        "--mount",
        `type=bind,source=${root}scripts,target=/tools,readonly`,
        "tfm-inc001-contract-validator:0.7.2",
        "/tools/validate-responses.py",
      ],
      { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
    );
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", () => {});
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? (process.stdout.write(output), resolve())
        : reject(
            new Error(
              "Validación de respuestas fallida; revisar esquema sin imprimir cuerpos",
            ),
          ),
    );
    child.stdin.end(JSON.stringify(records));
  });
  console.log(
    "Recorrido real completado: 23 operaciones, invitación y correo, login, permisos, cambio/recuperación, revocación y reactivación; datos sintéticos conservados.",
  );
  await anonymous.dispose();
  await secondSession.dispose();
} catch (error) {
  console.error(
    "Recorrido detenido: " +
      (error instanceof SafeSmokeError
        ? error.message
        : "fallo de herramienta o navegador; no se imprimen entradas, enlaces ni credenciales"),
  );
  process.exitCode = 1;
} finally {
  for (const context of contexts) await context.close();
  await browser.close();
}
