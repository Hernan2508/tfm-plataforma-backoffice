import { test, expect } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import {
  fillSecret,
  openNavigation,
  openUserMenu,
  textContrastSample,
} from "../sensitive";

const file = process.env.INC001_FIXTURES;
const fixture =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
test.skip(
  !fixture?.old_pending_notice || !process.env.INC001_BASE_URL,
  "Requiere cohorte sintética con pendiente antiguo y ventana nueva",
);

test("Campana Pendientes encuentra aviso antiguo tras65leídos y conserva Todas rutas y scroll", async ({
  page,
}, info) => {
  test.setTimeout(60_000);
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
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
  const bell = page.getByRole("button", {
    name: "Notificaciones",
    exact: true,
  });
  const inbox = page.getByRole("dialog", {
    name: "Notificaciones",
    exact: true,
  });
  const items = inbox.locator(".notifications-history li");
  for (const theme of ["light", "dark"] as const) {
    const themeButton = page.getByRole("button", {
      name: theme === "light" ? "Activar tema claro" : "Activar tema oscuro",
      exact: true,
    });
    if (await themeButton.isVisible()) await themeButton.click();
    await bell.click();
    await expect(bell).toHaveAttribute("aria-expanded", "true");
    await expect(bell).toHaveClass(/is-active/);
    await expect(
      inbox.getByRole("tab", { name: "Pendientes", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(items).toHaveCount(1);
    await expect(
      inbox.getByText("QA pendiente antiguo", { exact: true }),
    ).toBeVisible();
    await expect(bell.locator(".notifications-count")).toHaveText("1");
    const bounds = await inbox.boundingBox();
    const anchor = await bell.boundingBox();
    expect(bounds && anchor).toBeTruthy();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );
    expect(bounds!.y).toBeGreaterThanOrEqual(anchor!.y + anchor!.height);
    expect(await textContrastSample(bell)).toBeGreaterThanOrEqual(3);
    await page.screenshot({
      path: info.outputPath(`campana-pendiente-antiguo-${theme}.png`),
    });
    await inbox.getByRole("tab", { name: "Todas", exact: true }).click();
    await expect(items).toHaveCount(20);
    await expect(inbox.locator(".notifications-toolbar")).toContainText(
      "66 avisos · 1 sin leer",
    );
    await expect(
      inbox.getByText("QA pendiente antiguo", { exact: true }),
    ).toHaveCount(0);
    await expect(
      inbox.getByRole("button", {
        name: "Cargar más notificaciones",
        exact: true,
      }),
    ).toBeEnabled();
    await inbox
      .getByRole("button", { name: "Cerrar notificaciones", exact: true })
      .click();
    await expect(bell).not.toHaveClass(/is-active/);
    await expect(bell).toBeFocused();
  }
  await bell.click();
  const read = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        `/api/v1/notifications/${fixture.old_pending_notice}` &&
      response.request().method() === "PATCH",
  );
  await inbox
    .getByRole("button", { name: "Marcar como leída", exact: true })
    .click();
  expect((await read).status()).toBe(200);
  await expect(items).toHaveCount(0);
  await expect(
    inbox.getByText("No tienes notificaciones pendientes", { exact: true }),
  ).toBeVisible();
  await expect(bell.locator(".notifications-count")).toHaveCount(0);
  await inbox.getByRole("tab", { name: "Todas", exact: true }).click();
  await expect(items).toHaveCount(20);
  for (const count of [40, 60]) {
    await inbox
      .getByRole("button", { name: "Cargar más notificaciones", exact: true })
      .click();
    await expect(items).toHaveCount(count);
  }
  await inbox
    .getByRole("button", { name: "Cargar más notificaciones", exact: true })
    .click();
  const old = items.filter({ hasText: "QA pendiente antiguo" });
  await expect(old.getByText("Leída", { exact: true })).toBeVisible();
  expect(await items.count()).toBeLessThanOrEqual(60);
  await expect(inbox.locator(".notifications-toolbar")).toContainText(
    "66 avisos · 0 sin leer",
  );
  await expect(
    inbox.getByRole("button", {
      name: "Cargar más notificaciones",
      exact: true,
    }),
  ).toHaveCount(0);
  await inbox
    .getByRole("button", { name: "Volver a recientes", exact: true })
    .click();
  await expect(items).toHaveCount(20);
  await inbox
    .getByRole("button", { name: "Cerrar notificaciones", exact: true })
    .click();
  await page.goto("/profile");
  await expect(
    page.getByRole("heading", { name: "Mi perfil", exact: true }),
  ).toBeVisible();
  await expect(page.locator("footer")).toHaveCount(0);
  await expect(
    page.getByText("Desarrollado por el equipo de BIGIC", { exact: true }),
  ).toHaveCount(0);
  await page.goto("/security");
  await page.locator(".own-sessions-revoke-all > summary").click();
  await page
    .getByRole("button", { name: "Cerrar todas mis sesiones", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(
    page.getByRole("button", {
      name: "Cerrar todas mis sesiones",
      exact: true,
    }),
  ).toBeInViewport();
  expect(
    await page.locator("main#content").evaluate((element) => element.scrollTop),
  ).toBeGreaterThan(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: info.outputPath("perfil-scroll-final-sin-footer.png"),
  });
  await page
    .locator("main#content")
    .evaluate((element) => element.scrollTo(0, 0));
  const trigger = page.getByRole("button", { name: /^Menú de / });
  const arrowBefore = await trigger
    .locator(":scope > svg")
    .evaluate((element) => getComputedStyle(element).transform);
  const menu = await openUserMenu(page);
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  if (info.project.name === "desktop") {
    await expect(trigger.locator(":scope > svg")).toBeVisible();
    await expect
      .poll(() =>
        trigger
          .locator(":scope > svg")
          .evaluate((element) => getComputedStyle(element).transform),
      )
      .not.toBe(arrowBefore);
  } else {
    await expect(trigger.locator(":scope > svg")).toBeHidden();
  }
  await menu.getByRole("link", { name: "Mi perfil", exact: true }).click();
  await expect(menu).not.toBeVisible();
  await (
    await openNavigation(page)
  )
    .getByRole("link", { name: "Inicio", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
  await page.goto("/profile");
  await expect(
    page.getByRole("heading", { name: "Mi perfil", exact: true }),
  ).toBeVisible();
});
