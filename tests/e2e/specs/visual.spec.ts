import { test, expect, type Page } from "@playwright/test";
import { readFileSync, existsSync } from "node:fs";
import { fillSecret, openNavigation } from "../sensitive";
import { randomUUID } from "node:crypto";

const file = process.env.INC001_FIXTURES;
const fixture =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
test.skip(
  !fixture || !process.env.INC001_BASE_URL,
  "Aceptación estable y fixtures propios requeridos",
);

async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  // Capturas auxiliares, sin contraseñas, cookies, URL de token ni datos reales.
  await page.screenshot({
    path: test.info().outputPath(`${name}.png`),
    fullPage: true,
  });
}

test("PA-ACC-010 recorrido visual móvil recuperación y activación", async ({
  page,
}, info) => {
  test.skip(
    info.project.name !== "mobile",
    "Recorrido móvil acotado; ciclo SMTP cubierto por mail-lifecycle",
  );
  await page.goto("/login");
  await page
    .getByRole("link", { name: "¿Olvidaste tu contraseña?", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Recupera tu contraseña", exact: true }),
  ).toBeVisible();
  await capture(page, "recuperacion");
  await page.goto("/create-access");
  await expect(
    page.getByRole("heading", { name: "Crear tu acceso", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Esta plataforma no tiene registro público.", {
      exact: false,
    }),
  ).toBeVisible();
  await capture(page, "invitacion-instrucciones");
  await page.goto("/invitations/accept");
  await expect(page.getByRole("alert")).toBeVisible();
  await capture(page, "activacion-sin-enlace");
  // Solo presentación del formulario: token inválido sintético, sin envío ni correo.
  await page.goto(`/invitations/accept#token=invalid-visual-${randomUUID()}`);
  await expect.poll(() => new URL(page.url()).hash).toBe("");
  await expect(
    page.getByRole("button", { name: "Activar cuenta", exact: true }),
  ).toBeVisible();
  await capture(page, "activacion-formulario");
});

test("PA-ACC-010 revisión visual login sin desbordamiento de página", async ({
  page,
}) => {
  await page.goto("/login");
  await expect(
    page.getByRole("heading", { name: "Inicia sesión", exact: true }),
  ).toBeVisible();
  await capture(page, "login");
});

test("PA-ACC-010 revisión visual shell y cuentas con datos sintéticos", async ({
  page,
}) => {
  expect(
    Boolean(fixture.profiles.admin_visual),
    "Preparar fixtures nuevos para revisión visual",
  ).toBe(true);
  await page.goto("/login");
  await page
    .getByLabel("Correo", { exact: true })
    .fill(fixture.profiles.admin_visual.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    fixture.profiles.admin_visual.password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Mi perfil", exact: true }),
  ).toBeVisible();
  await capture(page, "shell");
  await (
    await openNavigation(page)
  )
    .getByRole("link", { name: "Cuentas", exact: true })
    .click();
  await expect(
    page.getByRole("table", { name: "Cuentas autorizadas" }),
  ).toBeVisible();
  await capture(page, "cuentas");
});
