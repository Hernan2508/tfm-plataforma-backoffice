import { test, expect } from "@playwright/test";
import { readFileSync, existsSync } from "node:fs";
import { fillSecret, openNavigation, logoutFromMenu } from "../sensitive";

const path = process.env.INC001_FIXTURES;
const fixture =
  path && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
test.skip(
  !fixture || !process.env.INC001_BASE_URL,
  "Aceptación estable y fixtures propios requeridos",
);

test("PA-ACC-010 RF-ACC-013 rutas protegidas no muestran datos sin sesión", async ({
  page,
}) => {
  for (const route of [
    "/profile",
    "/users",
    "/capabilities",
    "/masters",
    "/audit",
  ]) {
    await page.goto(route);
    await expect(
      page.getByRole("heading", { name: "Inicia sesión", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Principal" }),
    ).toHaveCount(0);
    await expect(
      page.getByText(fixture.profiles.reader.email, { exact: true }),
    ).toHaveCount(0);
  }
});

test("PA-ACC-002 CA-ACC-002 historial atrás adelante no restaura identidad tras logout", async ({
  page,
}) => {
  await page.goto("/login");
  await page
    .getByLabel("Correo", { exact: true })
    .fill(fixture.profiles.reader.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    fixture.profiles.reader.password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Mi perfil", exact: true }),
  ).toBeVisible();
  await (
    await openNavigation(page)
  )
    .getByRole("link", { name: "Catálogo", exact: true })
    .click();
  await expect(page).toHaveURL(/\/masters$/);
  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "Mi perfil", exact: true }),
  ).toBeVisible();
  await page.goForward();
  await expect(
    page.getByRole("heading", { name: "Catálogo sintético", exact: true }),
  ).toBeVisible();
  await page.goto("/qa-pagina-inexistente");
  await expect(
    page.getByRole("heading", { name: "Página no encontrada", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Ir a mi perfil", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Mi perfil", exact: true }),
  ).toBeVisible();
  await logoutFromMenu(page);
  await expect(
    page.getByRole("heading", { name: "Inicia sesión", exact: true }),
  ).toBeVisible();
  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "Inicia sesión", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(fixture.profiles.reader.email, { exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText(/Maestra browser sintética/)).toHaveCount(0);
  expect((await page.request.get("/api/v1/auth/me")).status()).toBe(403);
});

test("PA-ACC-010 RF-ACC-013 menú móvil mueve foco y Escape lo devuelve", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "mobile",
    "Control específico de menú móvil",
  );
  await page.goto("/login");
  await page
    .getByLabel("Correo", { exact: true })
    .fill(fixture.profiles.empty.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    fixture.profiles.empty.password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Mi perfil", exact: true }),
  ).toBeVisible();
  const toggle = page.getByRole("button", { name: "Abrir menú", exact: true });
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "Cerrar menú", exact: true }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(
    page
      .getByRole("navigation", { name: "Principal" })
      .getByRole("link")
      .first(),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(
    page.getByRole("navigation", { name: "Principal" }),
  ).toBeHidden();
});
