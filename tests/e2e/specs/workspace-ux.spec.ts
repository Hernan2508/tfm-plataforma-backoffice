import { test, expect, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { fillSecret, logoutFromMenu, openNavigation } from "../sensitive";

const fixtureFile = process.env.INC001_FIXTURES;
const fixture =
  fixtureFile && existsSync(fixtureFile)
    ? JSON.parse(readFileSync(fixtureFile, "utf8"))
    : undefined;
test.skip(
  !fixture?.operational_masters || !process.env.INC001_BASE_URL,
  "Requiere cohorte sintética propia y aceptación estable",
);

async function enter(page: Page, actor: { email: string; password: string }) {
  await page.goto("/login");
  await page.getByLabel("Correo", { exact: true }).fill(actor.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    actor.password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
}

test("Workspace visual buscador altura contenido y scroll", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(10_000);
  await enter(page, fixture.profiles.master_owner);
  const trigger = page.getByRole("button", {
    name: "Buscar páginas (Ctrl+K)",
    exact: true,
  });
  const modal = page.getByRole("dialog", {
    name: "Ir a una página",
    exact: true,
  });
  const input = modal.getByLabel("Buscar en tus accesos", { exact: true });
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
    for (const theme of ["light", "dark"]) {
      const toggle = page.getByRole("button", {
        name: /^Activar tema (claro|oscuro)$/,
      });
      await expect(toggle).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== theme)
        await toggle.click();
      await trigger.focus();
      await page.keyboard.press("Control+k");
      await input.fill("QA");
      await expect(modal.locator(".quick-navigation-results li")).toHaveCount(
        2,
      );
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const small = await modal.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const surface = element
          .querySelector(".modal-surface")!
          .getBoundingClientRect();
        const body = element
          .querySelector(".modal-body")!
          .getBoundingClientRect();
        const list = element
          .querySelector(".quick-navigation-results")!
          .getBoundingClientRect();
        return {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          surfaceHeight: surface.height,
          bodyHeight: body.height,
          blankBottom: body.bottom - list.bottom,
        };
      });
      console.log(`QA search short ${width}-${theme}:`, JSON.stringify(small));
      expect(small.x).toBeGreaterThanOrEqual(16);
      expect(small.y).toBeGreaterThanOrEqual(16);
      expect(small.x + small.width).toBeLessThanOrEqual(width - 16);
      expect(small.y + small.height).toBeLessThanOrEqual(
        page.viewportSize()!.height - 16,
      );
      expect(Math.abs(small.height - small.surfaceHeight)).toBeLessThanOrEqual(
        4,
      );
      expect(small.blankBottom).toBeLessThanOrEqual(32);
      await page.screenshot({
        path: info.outputPath(`buscador-${width}-${theme}-dos-resultados.png`),
        animations: "disabled",
      });
      await input.fill("");
      const body = modal.locator(".modal-body");
      const long = await body.evaluate((element) => ({
        count: element.querySelectorAll("li").length,
        client: element.clientHeight,
        scroll: element.scrollHeight,
        overflowY: getComputedStyle(element).overflowY,
      }));
      console.log(`QA search list ${width}-${theme}:`, JSON.stringify(long));
      expect(long.count).toBeGreaterThan(2);
      expect(["auto", "scroll"]).toContain(long.overflowY);
      if (width === 320) expect(long.scroll).toBeGreaterThan(long.client);
      await body.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await expect(
        modal.locator(".quick-navigation-results li").last(),
      ).toBeInViewport({ ratio: 1 });
      const close = modal.getByRole("button", {
        name: "Cerrar búsqueda",
        exact: true,
      });
      await expect(close).toBeInViewport({ ratio: 1 });
      const closeBox = (await close.boundingBox())!;
      expect(closeBox.width).toBeGreaterThanOrEqual(44);
      expect(closeBox.height).toBeGreaterThanOrEqual(44);
      await page.screenshot({
        path: info.outputPath(`buscador-${width}-${theme}-lista-final.png`),
        animations: "disabled",
      });
      await modal.press("Escape");
      await expect(modal).not.toBeVisible();
      await expect(trigger).toBeFocused();
    }
  }
});

test("Workspace focal Home navegacion preferencias y busqueda autorizada", async ({
  page,
}, info) => {
  test.setTimeout(150_000);
  page.setDefaultTimeout(10_000);
  if (info.project.name === "mobile")
    await page.setViewportSize({ width: 320, height: 844 });
  const master = fixture.operational_masters.backs_agrupados;
  const actors = [
    ["supervisor", fixture.profiles.master_owner],
    ["visor", fixture.profiles.master_reader],
    ["admin", fixture.team_profiles.admin],
  ] as const;
  for (const [role, actor] of actors) {
    await enter(page, actor);
    const writes: string[] = [];
    const record = (request: import("@playwright/test").Request) => {
      if (
        /\/api\/v1\/masters/.test(request.url()) &&
        ["POST", "PATCH", "PUT", "DELETE"].includes(request.method())
      )
        writes.push(request.method());
    };
    page.on("request", record);
    const summaryResponse = await page.request.get(
      "/api/v1/masters/home-summary",
    );
    expect(summaryResponse.status()).toBe(200);
    const summary = await summaryResponse.json();
    const totals = page.locator(".home-totals");
    for (const [label, count] of [
      ["Maestras con lectura", summary.readable_masters_total],
      ["Borradores abiertos", summary.drafts.total],
      ["Importaciones pendientes", summary.imports.total],
      ["Versiones publicadas", summary.recent_versions.total],
    ]) {
      await expect(
        totals
          .locator("div")
          .filter({ hasText: String(label) })
          .locator("dd"),
      ).toHaveText(String(count));
    }
    const allowedResponse = await page.request.get("/api/v1/masters");
    expect(allowedResponse.status()).toBe(200);
    const allowed = new Set(
      (await allowedResponse.json()).results.map(
        (item: { id: string }) => `/masters/${item.id}`,
      ),
    );
    const menuTrigger = page.getByRole("button", { name: /^Menú de / });
    await menuTrigger.click();
    const account = page.getByRole("dialog", {
      name: "Mi cuenta",
      exact: true,
    });
    await account.getByText("Mi trabajo", { exact: true }).click();
    const work = account.locator(".my-work-summary");
    await expect(work).toBeVisible();
    const permittedWork = new Set(
      [
        ...summary.drafts.items,
        ...summary.imports.items,
        ...summary.recent_versions.items,
      ].map((item: { master_id: string }) => item.master_id),
    );
    for (const link of await work.locator('a[href^="/masters/"]').all())
      expect(
        permittedWork.has((await link.getAttribute("href"))!.split("/")[2]),
      ).toBe(true);
    await account
      .getByText("Preferencias de interfaz", { exact: true })
      .click();
    if (role !== "supervisor") {
      await expect(
        account.getByRole("combobox", {
          name: "Texto de navegación y cabeceras",
          exact: true,
        }),
      ).toHaveValue("normal");
      const own = await page.evaluate(
        (id) =>
          JSON.parse(
            localStorage.getItem(`bigic.interface.v1:${id}`) ?? "null",
          ),
        actor.id,
      );
      expect(own?.favorites ?? []).toEqual([]);
    }
    await account
      .getByRole("combobox", {
        name: "Texto de navegación y cabeceras",
        exact: true,
      })
      .selectOption("large");
    await account
      .getByRole("combobox", {
        name: "Densidad de navegación y tarjetas",
        exact: true,
      })
      .selectOption("compact");
    await account
      .getByRole("combobox", { name: "Movimiento", exact: true })
      .selectOption("reduced");
    await account.press("Escape");
    await expect(menuTrigger).toBeFocused();
    await expect(page.locator(".app-shell")).toHaveAttribute(
      "data-interface-text",
      "large",
    );
    await expect(page.locator(".app-shell")).toHaveAttribute(
      "data-interface-motion",
      "reduced",
    );
    for (const theme of ["light", "dark"]) {
      const toggle = page.getByRole("button", {
        name: /^Activar tema (claro|oscuro)$/,
      });
      await expect(toggle).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== theme)
        await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.keyboard.press("Control+k");
      const search = page.getByRole("dialog", {
        name: "Ir a una página",
        exact: true,
      });
      await search
        .getByLabel("Buscar en tus accesos", { exact: true })
        .fill("QA");
      for (const link of await search.locator('a[href^="/masters/"]').all()) {
        const href = (await link.getAttribute("href"))!;
        if (href !== "/masters/responsibilities")
          expect(allowed.has(href)).toBe(true);
      }
      await expect(search).toBeInViewport({ ratio: 1 });
      await page.screenshot({
        path: info.outputPath(`workspace-${role}-${theme}-busqueda.png`),
        animations: "disabled",
      });
      await search.press("Escape");
      const helpTrigger = page.getByRole("button", {
        name: "Ayuda de esta página",
        exact: true,
      });
      await helpTrigger.click();
      const help = page.getByRole("dialog", { name: /^Ayuda · / });
      await expect(help).toBeInViewport({ ratio: 1 });
      if (role === "supervisor")
        await page.screenshot({
          path: info.outputPath(`workspace-${role}-${theme}-ayuda.png`),
          animations: "disabled",
        });
      await help.press("Escape");
      await expect(helpTrigger).toBeFocused();
      const header = page.locator(".topbar");
      const headerMetrics = await header.evaluate((element) => {
        const brand = element.querySelector(".brand")?.getBoundingClientRect();
        const actions = element
          .querySelector(".topbar-actions")!
          .getBoundingClientRect();
        return {
          overflow: element.scrollWidth > element.clientWidth,
          separated:
            !brand ||
            brand.right <= actions.left ||
            brand.bottom <= actions.top,
        };
      });
      expect(headerMetrics.overflow).toBe(false);
      expect(headerMetrics.separated).toBe(true);
      await page
        .getByRole("heading", { name: "Inicio", exact: true })
        .scrollIntoViewIfNeeded();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.screenshot({
        path: info.outputPath(`workspace-${role}-${theme}-home.png`),
        animations: "disabled",
      });
      if (role === "supervisor") {
        await menuTrigger.click();
        await expect(account).toBeInViewport({ ratio: 1 });
        const textMetrics = await account.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          return Array.from(
            element.querySelectorAll("a, select, summary, button"),
          )
            .filter((item) => item.getClientRects().length)
            .every((item) => {
              const rect = item.getBoundingClientRect();
              return rect.left >= bounds.left && rect.right <= bounds.right;
            });
        });
        expect(textMetrics).toBe(true);
        const workDetails = account.locator(".user-work");
        if ((await workDetails.getAttribute("open")) === null)
          await workDetails.locator("summary").click();
        await workDetails.locator("summary").scrollIntoViewIfNeeded();
        await page.screenshot({
          path: info.outputPath(`workspace-${role}-${theme}-mi-trabajo.png`),
          animations: "disabled",
        });
        const preferences = account.locator(".interface-preferences");
        if ((await preferences.getAttribute("open")) === null)
          await preferences.locator("summary").click();
        await preferences
          .getByRole("combobox", {
            name: "Texto de navegación y cabeceras",
            exact: true,
          })
          .scrollIntoViewIfNeeded();
        await page.screenshot({
          path: info.outputPath(`workspace-${role}-${theme}-preferencias.png`),
          animations: "disabled",
        });
        await account.press("Escape");
        await expect(menuTrigger).toBeFocused();
      }
    }
    if (role === "supervisor") {
      const nav = await openNavigation(page);
      const masters = nav.getByRole("button", {
        name: "Maestras",
        exact: true,
      });
      if ((await masters.getAttribute("aria-expanded")) !== "true")
        await masters.click();
      await nav
        .getByRole("button", {
          name: `Agregar a favoritos: ${master.name}`,
          exact: true,
        })
        .click();
      if (info.project.name === "desktop") {
        await page
          .getByRole("button", { name: "Colapsar barra lateral", exact: true })
          .click();
        await masters.click();
        const flyout = page.getByRole("dialog", {
          name: "Maestras",
          exact: true,
        });
        await expect(flyout).toBeInViewport({ ratio: 1 });
        await expect(page.locator(".workspace")).toHaveClass(/is-collapsed/);
        await page.screenshot({
          path: info.outputPath("workspace-flyout.png"),
          animations: "disabled",
        });
        await flyout.press("Escape");
        await expect(masters).toBeFocused();
        await expect(page.locator(".workspace")).toHaveClass(/is-collapsed/);
      } else {
        await expect(page.locator(".workspace-sidebar")).toBeInViewport({
          ratio: 1,
        });
        await page.screenshot({
          path: info.outputPath("workspace-menu-mobile.png"),
          animations: "disabled",
        });
        await page
          .getByRole("button", { name: "Cerrar menú", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: "Abrir menú", exact: true }),
        ).toBeFocused();
      }
      await page.goto(
        `/masters/${master.id}/drafts/${master.comparison.after_id}`,
      );
      await expect(page.locator(".master-sheet")).toHaveClass(/is-comfortable/);
      await page
        .getByRole("button", { name: /^Nota_QA, fila 1:/ })
        .press("Enter");
      const input = page.getByLabel("Valor de Nota_QA", { exact: true });
      await input.fill("QA buffer Ctrl K");
      await page.keyboard.press("Control+k");
      const search = page.getByRole("dialog", {
        name: "Ir a una página",
        exact: true,
      });
      await expect(search).toBeVisible();
      await search.press("Escape");
      await page.screenshot({
        path: info.outputPath("workspace-ctrlk-retorno-celda.png"),
        animations: "disabled",
      });
      if (await input.count()) {
        await expect(input).toBeFocused();
        await expect(input).toHaveValue("QA buffer Ctrl K");
        await input.blur();
      } else {
        const restored = page.getByRole("button", {
          name: "Nota_QA, fila 1: QA buffer Ctrl K",
          exact: true,
        });
        await expect(restored).toBeFocused();
        await expect(restored.locator("..")).toHaveAttribute(
          "aria-selected",
          "true",
        );
      }
      await page
        .getByRole("button", { name: "Descartar cambios", exact: true })
        .click();
      await page.reload();
      await expect(page.locator(".app-shell")).toHaveAttribute(
        "data-interface-text",
        "large",
      );
      const own = await page.evaluate(
        (id) =>
          JSON.parse(
            localStorage.getItem(`bigic.interface.v1:${id}`) ?? "null",
          ),
        actor.id,
      );
      expect(own.favorites).toContain(`/masters/${master.id}`);
      expect(Object.keys(own).sort()).toEqual([
        "collapsed",
        "density",
        "expanded",
        "favorites",
        "homeHidden",
        "homeOrder",
        "motion",
        "recent",
        "text",
      ]);
    }
    expect(writes).toEqual([]);
    page.off("request", record);
    const signedOut = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/v1/auth/logout" &&
        response.request().method() === "POST",
    );
    await logoutFromMenu(page);
    expect((await signedOut).status()).toBe(204);
    await expect(
      page.getByRole("button", { name: "Entrar", exact: true }),
    ).toBeVisible();
  }
});
