import { test, expect, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { fillSecret, openNavigation, openUserMenu } from "../sensitive";

const file = process.env.INC001_FIXTURES;
const f =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
test.skip(
  !f || !process.env.INC001_BASE_URL,
  "Aceptación estable y fixtures propios requeridos",
);

async function keyboardInventory(page: Page) {
  await expect(page.locator("h1")).toBeFocused();
  const inventory = await page.evaluate(() => {
    const visible = (e: HTMLElement) => {
      const closed = e.closest("details:not([open])");
      if (closed && e !== closed.querySelector(":scope > summary"))
        return false;
      return (
        !!e.getClientRects().length &&
        getComputedStyle(e).visibility !== "hidden"
      );
    };
    const controls = [
      ...document.querySelectorAll<HTMLElement>("input,select,textarea"),
    ].filter(visible);
    const unlabeled = controls.filter(
      (e) =>
        !(e as HTMLInputElement).labels?.length &&
        !e.getAttribute("aria-label") &&
        !e.getAttribute("aria-labelledby"),
    );
    const nodes = [
      ...document.querySelectorAll<HTMLElement>(
        "a[href],button,input,select,textarea,summary,[tabindex]",
      ),
    ].filter((e) => visible(e) && e.tabIndex >= 0 && !e.matches(":disabled"));
    nodes.forEach((e, i) => (e.dataset.qaTab = String(i)));
    return {
      unlabeled: unlabeled.length,
      positiveTabindex: nodes.filter((e) => e.tabIndex > 0).length,
      expected: nodes.map((e) => e.dataset.qaTab!),
    };
  });
  expect(inventory.unlabeled).toBe(0);
  expect(inventory.positiveTabindex).toBe(0);
  const seen = new Set<string>();
  for (let n = 0; n < inventory.expected.length + 5; n++) {
    await page.keyboard.press("Tab");
    const id = await page.evaluate(
      () => (document.activeElement as HTMLElement)?.dataset.qaTab,
    );
    if (id) seen.add(id);
  }
  const missed = inventory.expected.filter((id) => !seen.has(id));
  const details = await page.evaluate(
    (ids) =>
      ids.map((id) => {
        const el = document.querySelector<HTMLElement>(`[data-qa-tab="${id}"]`);
        return {
          tag: el?.tagName,
          type: el?.getAttribute("type"),
          name: el?.getAttribute("name"),
          disabled: el?.matches(":disabled"),
        };
      }),
    missed,
  );
  expect(details, `Foco pendiente en ${new URL(page.url()).pathname}`).toEqual(
    [],
  );
}

for (const [route, heading] of [
  ["/login", "Inicia sesión"],
  ["/password-reset", "Recupera tu contraseña"],
  [
    "/password-reset/confirm#token=synthetic-invalid",
    "Establece una nueva contraseña",
  ],
  ["/invitations/accept#token=synthetic-invalid", "Activa tu cuenta"],
]) {
  test(`PA-ACC-010 RF-ACC-013 teclado etiquetas foco ${route.split("#")[0]}`, async ({
    page,
  }) => {
    await page.goto(route);
    await expect(
      page.getByRole("heading", { name: heading, exact: true }),
    ).toBeVisible();
    await keyboardInventory(page);
    if (route.includes("#")) {
      const secret = randomBytes(32).toString("base64url");
      await fillSecret(
        page.getByLabel("Nueva contraseña", { exact: true }),
        secret,
      );
      await fillSecret(
        page.getByLabel("Confirmar nueva contraseña", { exact: true }),
        secret,
      );
      const button = page.getByRole("button", {
        name: route.startsWith("/invitations")
          ? "Activar cuenta"
          : "Restablecer contraseña",
        exact: true,
      });
      await button.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("alert")).toBeVisible();
      expect(
        await page
          .getByRole("alert")
          .evaluate(
            (e) =>
              document.activeElement === e ||
              !!document.activeElement?.contains(e),
          ),
      ).toBe(true);
    }
  });
}

test("PA-ACC-010 RF-ACC-013 teclado en perfil cuentas detalle facultades catálogo auditoría y salida", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto("/login");
  await page.getByLabel("Correo", { exact: true }).fill(f.profiles.admin.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    f.profiles.admin.password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Mi perfil", exact: true }),
  ).toBeVisible();
  for (const [route, heading] of [
    ["/profile", "Mi perfil"],
    ["/users", "Cuentas"],
    [`/users/${f.profiles.reader.id}`, "Detalle de cuenta"],
    ["/capabilities", "Facultades"],
    ["/masters", "Catálogo sintético"],
    ["/audit", "Auditoría de acceso"],
  ]) {
    await page.goto(route);
    await expect(
      page.getByRole("heading", { name: heading, exact: true }),
    ).toBeVisible();
    await page.waitForLoadState("networkidle");
    const summaries = page.locator("summary");
    for (let i = 0; i < (await summaries.count()); i++) {
      const summary = summaries.nth(i);
      if (await summary.isVisible()) {
        const open = await summary.evaluate((e) =>
          e.parentElement?.hasAttribute("open"),
        );
        if (!open) {
          await summary.focus();
          await page.keyboard.press("Enter");
        }
      }
    }
    await page.locator("h1").focus();
    await keyboardInventory(page);
    if (route === "/masters")
      await expect(page.getByRole("alert")).toBeVisible();
  }
  const accountMenu = await openUserMenu(page);
  const logout = accountMenu.getByRole("button", {
    name: "Cerrar sesión",
    exact: true,
  });
  await logout.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Inicia sesión", exact: true }),
  ).toBeFocused();
  await expect(
    page.getByText(f.profiles.admin.email, { exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Principal" })).toHaveCount(
    0,
  );
});

test("PA-ACC-010 RF-ACC-013 catálogo autorizado y etiquetas de sus referencias", async ({
  page,
}) => {
  await page.goto("/login");
  await page
    .getByLabel("Correo", { exact: true })
    .fill(f.profiles.reader.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    f.profiles.reader.password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Mi perfil", exact: true }),
  ).toBeVisible();
  await (
    await openNavigation(page)
  )
    .getByRole("link", { name: "Catálogo", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Catálogo sintético", exact: true }),
  ).toBeFocused();
  await page.waitForLoadState("networkidle");
  await keyboardInventory(page);
  await expect(page.getByText(/Maestra browser sintética A/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: /importar|publicar|editar/i }),
  ).toHaveCount(0);
});

for (const context of ["recuperación", "invitación", "perfil"]) {
  test(`PA-ACC-010 RF-ACC-013 no coincidentes recibe foco en ${context}`, async ({
    page,
  }) => {
    let buttonName = "Restablecer contraseña";
    if (context === "perfil") {
      await page.goto("/login");
      await page
        .getByLabel("Correo", { exact: true })
        .fill(f.profiles.authorizer.email);
      await fillSecret(
        page.getByLabel("Contraseña", { exact: true }),
        f.profiles.authorizer.password,
      );
      await page.getByRole("button", { name: "Entrar", exact: true }).focus();
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("heading", { name: "Mi perfil", exact: true }),
      ).toBeVisible();
      await fillSecret(
        page.getByLabel("Contraseña actual", { exact: true }),
        f.profiles.authorizer.password,
      );
      buttonName = "Cambiar contraseña";
    } else {
      await page.goto(
        context === "invitación"
          ? "/invitations/accept#token=synthetic-invalid"
          : "/password-reset/confirm#token=synthetic-invalid",
      );
      if (context === "invitación") buttonName = "Activar cuenta";
    }
    let changes = 0;
    page.on("request", (r) => {
      if (
        /password-change|password-reset\/confirm|invitations\/accept/.test(
          new URL(r.url()).pathname,
        ) &&
        r.method() === "POST"
      )
        changes++;
    });
    await fillSecret(
      page.getByLabel("Nueva contraseña", { exact: true }),
      randomBytes(32).toString("base64url"),
    );
    await fillSecret(
      page.getByLabel("Confirmar nueva contraseña", { exact: true }),
      randomBytes(32).toString("base64url"),
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      await page.getByRole("button", { name: buttonName, exact: true }).focus();
      await page.keyboard.press("Enter");
      const alert = page.getByRole("alert");
      await expect(alert).toHaveText("Las contraseñas nuevas no coinciden.");
      expect(
        await alert.evaluate(
          (e) =>
            document.activeElement === e ||
            !!document.activeElement?.contains(e),
        ),
      ).toBe(true);
    }
    expect(changes).toBe(0);
  });
}
