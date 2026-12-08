import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";

test.skip(
  !process.env.INC001_BASE_URL,
  "SPA y backend pendientes; INC001_BASE_URL requerido",
);

test("PA-ACC-010 VT-ARQ-006 primera visita anónima sin aviso de sesión terminada", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Inicia sesión" }),
  ).toBeVisible();
  await expect(
    page.getByText(/tu sesión terminó|la sesión ha vencido/i),
  ).toHaveCount(0);
});

test("PA-ACC-010 VT-ARQ-006 login con etiquetas y navegación por teclado", async ({
  page,
}) => {
  await page.goto("/login");
  const email = page.getByRole("textbox", { name: /correo|email/i });
  const password = page.getByLabel("Contraseña", { exact: true });
  await expect(email).toBeVisible();
  await expect(password).toBeVisible();
  await email.focus();
  await page.keyboard.type(`security-${randomUUID()}@acceptance.test`);
  await page.keyboard.press("Tab");
  await expect(password).toBeFocused();
  await page.keyboard.type(`invalid synthetic ${randomUUID()}`);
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
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("link", { name: "¿Olvidaste tu contraseña?", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  const submit = page.getByRole("button", {
    name: /entrar|iniciar sesión|acceder/i,
  });
  await expect(submit).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});

test("PA-ACC-009 CA-ACC-003 CSRF anónimo aplicado en el servidor", async ({
  request,
}) => {
  await request.get("/api/v1/auth/csrf");
  const response = await request.post("/api/v1/auth/password-reset/request", {
    data: { email: `security-${randomUUID()}@acceptance.test` },
  });
  expect(response.status()).toBe(403);
  expect((await response.json()).code).toBe("csrf_failed");
});

test("PA-ACC-010 CA-ACC-009 enlace retira fragmento y no contacta terceros", async ({
  page,
  baseURL,
}) => {
  const foreign: string[] = [];
  const origin = new URL(baseURL!).origin;
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (["http:", "https:"].includes(url.protocol) && url.origin !== origin) {
      foreign.push(url.origin);
      await route.abort();
    } else await route.continue();
  });
  await page.goto(`/password-reset/confirm#token=invalid-${randomUUID()}`);
  await expect.poll(() => new URL(page.url()).hash).toBe("");
  expect(foreign).toEqual([]);
});
