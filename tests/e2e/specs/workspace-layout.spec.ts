import { test, expect, type Page } from "@playwright/test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fillSecret, openUserMenu, logoutFromMenu } from "../sensitive";

const file = process.env.INC001_FIXTURES;
const fixture =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
test.skip(
  !fixture || !process.env.INC001_BASE_URL,
  "Requiere nueva imagen estable y cohorte propia",
);

async function login(page: Page, role: string) {
  await page.goto("/login");
  await page
    .getByLabel("Correo", { exact: true })
    .fill(fixture.profiles[role].email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    fixture.profiles[role].password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
}

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

test("Perfil visual accesos cuatro módulos desplegables y controles", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  test.skip(
    info.project.name !== "desktop",
    "Un login y dos tamaños en el mismo recorrido",
  );
  await page.setViewportSize({ width: 1920, height: 1080 });
  await login(page, "admin_visual");
  await page.goto("/profile");
  const main = page.locator("main#content");
  const access = main.locator("section.profile-access").filter({
    has: page.getByRole("heading", {
      name: "Mis permisos y accesos",
      exact: true,
    }),
  });
  await expect(access).toHaveCount(1);
  const moduleCounts = [
    ["Usuarios", 6],
    ["Permisos", 3],
    ["Maestras", 7],
    ["Actividad", 1],
  ] as const;
  const triggerFor = (name: string, count: number) =>
    access.getByRole("button", {
      name: `${name} ${count} ${count === 1 ? "acción disponible" : "acciones disponibles"}`,
      exact: true,
    });
  const metrics: unknown[] = [];
  const fit = async (label: string) => {
    const result = await page.evaluate(() => {
      const main = document.querySelector<HTMLElement>("main#content")!;
      const profile = document
        .querySelector(".profile-page")!
        .getBoundingClientRect();
      const mainBox = main.getBoundingClientRect();
      const topbar = document.querySelector(".topbar")!.getBoundingClientRect();
      const css = getComputedStyle(main);
      return {
        width: innerWidth,
        profileWidth: profile.width,
        expectedWidth:
          main.clientWidth -
          parseFloat(css.paddingLeft) -
          parseFloat(css.paddingRight),
        mainRight: mainBox.right,
        topbarRight: topbar.right,
        outerScroll: scrollY,
        outerOverflow: document.documentElement.scrollWidth > innerWidth,
        innerOverflow: main.scrollWidth > main.clientWidth,
        topbarShadow: getComputedStyle(document.querySelector(".topbar")!)
          .boxShadow,
        sidebarShadow: getComputedStyle(
          document.querySelector(".workspace-sidebar")!,
        ).boxShadow,
      };
    });
    metrics.push({ label, ...result });
    expect(
      Math.abs(result.profileWidth - result.expectedWidth),
    ).toBeLessThanOrEqual(1);
    expect(Math.abs(result.mainRight - result.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(result.topbarRight - result.width)).toBeLessThanOrEqual(1);
    expect(result.outerOverflow).toBe(false);
    expect(result.innerOverflow).toBe(false);
    expect(result.outerScroll).toBe(0);
    expect(result.topbarShadow).not.toBe("none");
    expect(result.sidebarShadow).not.toBe("none");
  };
  for (const width of [1920, 390]) {
    await page.setViewportSize({ width, height: width === 1920 ? 1080 : 844 });
    for (const theme of ["light", "dark"] as const) {
      const themeButton = page.getByRole("button", {
        name: theme === "light" ? "Activar tema claro" : "Activar tema oscuro",
        exact: true,
      });
      if (await themeButton.isVisible()) await themeButton.click();
      await expect(access.getByRole("button")).toHaveCount(4);
      for (const [name, count] of moduleCounts)
        await expect(triggerFor(name, count)).toHaveAttribute(
          "aria-expanded",
          "false",
        );
      await fit(`${width}-${theme}-cerrado`);
      await access.screenshot({
        path: info.outputPath(`accesos-${width}-${theme}-cerrados.png`),
      });
      for (const [name, count] of moduleCounts) {
        const trigger = triggerFor(name, count);
        await trigger.click();
        await expect(
          access.locator("button[aria-expanded='true']"),
        ).toHaveCount(1);
        await expect(trigger).toHaveAttribute("aria-expanded", "true");
        const panelId = (await trigger.getAttribute("aria-controls"))!;
        const panel = page.locator(`[id="${panelId}"]`);
        await expect(panel).toBeVisible();
        await expect(panel.getByRole("listitem")).toHaveCount(count);
        const spacing = await panel.locator("li").evaluateAll((items) =>
          items.map((item) => {
            const box = item.getBoundingClientRect();
            return {
              top: box.top,
              bottom: box.bottom,
              right: box.right,
              left: box.left,
            };
          }),
        );
        for (let index = 0; index < spacing.length; index++) {
          expect(spacing[index].left).toBeGreaterThanOrEqual(0);
          expect(spacing[index].right).toBeLessThanOrEqual(width);
          if (index)
            expect(
              spacing[index].top - spacing[index - 1].bottom,
            ).toBeGreaterThanOrEqual(8);
        }
        if (name === "Maestras") {
          const buckets = panel.locator(".profile-access-scope-group");
          await expect(buckets).toHaveCount(2);
          expect(
            (
              await Promise.all(
                (await buckets.all()).map((bucket) =>
                  bucket.locator("li").count(),
                ),
              )
            ).sort(),
          ).toEqual([1, 6]);
          await expect(
            panel.getByText("Solo recursos asignados · 1 maestra", {
              exact: true,
            }),
          ).toHaveCount(2);
          await access.screenshot({
            path: info.outputPath(`accesos-${width}-${theme}-maestras.png`),
          });
        }
        await fit(`${width}-${theme}-${name}`);
      }
      await triggerFor("Actividad", 1).click();
      await expect(access.locator("button[aria-expanded='true']")).toHaveCount(
        0,
      );
      const activity = triggerFor("Actividad", 1);
      await activity.focus();
      for (const [name, href] of [
        ["Ver maestras", "/masters"],
        ["Consultar mis accesos", "/capabilities"],
      ]) {
        const link = access.getByRole("link", { name, exact: true });
        await expect(link).toHaveAttribute("href", href);
        await expect(link.locator("svg")).toBeVisible();
        await page.keyboard.press("Tab");
        await expect(link).toBeFocused();
        expect(
          await link.evaluate(
            (element) => getComputedStyle(element).outlineStyle,
          ),
        ).not.toBe("none");
      }
    }
  }
  for (const [name, path] of [
    ["Ver maestras", "/masters"],
    ["Consultar mis accesos", "/capabilities"],
  ]) {
    await access.getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(main.getByRole("heading", { level: 1 })).toBeVisible();
    await page.goto("/profile");
    await expect(access).toBeVisible();
  }
  await page.setViewportSize({ width: 1920, height: 1080 });
  for (const theme of ["light", "dark"] as const) {
    const themeButton = page.getByRole("button", {
      name: theme === "light" ? "Activar tema claro" : "Activar tema oscuro",
      exact: true,
    });
    if (await themeButton.isVisible()) await themeButton.click();
    for (const collapsed of [false, true]) {
      const button = page.getByRole("button", {
        name: collapsed ? "Expandir barra lateral" : "Colapsar barra lateral",
        exact: true,
      });
      await expect(button).toBeVisible();
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(48);
      await expect(button.locator("svg")).toBeVisible();
      await main.evaluate((element) => element.scrollTo(0, 0));
      await fit(`sidebar-${theme}-${collapsed}`);
      await page.screenshot({
        path: info.outputPath(
          `sidebar-${theme}-${collapsed ? "colapsado" : "expandido"}.png`,
        ),
      });
      await button.click();
    }
  }
  writeFileSync(
    info.outputPath("accesos-visual-metricas.json"),
    JSON.stringify(metrics, null, 2),
  );
});

test("Perfil visual ancho útil gutter sidebar y movimiento reducido", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  test.skip(
    info.project.name !== "desktop",
    "Un recorrido con tres tamaños y un login",
  );
  await page.setViewportSize({ width: 1920, height: 1080 });
  await login(page, "reader");
  await page.goto("/profile");
  await expect(
    page.getByRole("heading", {
      name: "Datos personales y contacto laboral",
      exact: true,
    }),
  ).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Principal", exact: true });
  const main = page.locator("main#content");
  const measurements: unknown[] = [];
  const geometry = async (label: string, mobile = false) => {
    const measured = await page.evaluate(() => {
      const rect = (selector: string) => {
        const box = document.querySelector(selector)!.getBoundingClientRect();
        return { left: box.left, right: box.right, width: box.width };
      };
      const content = document.querySelector<HTMLElement>("main#content")!;
      const css = getComputedStyle(content);
      return {
        viewport: innerWidth,
        topbar: rect(".topbar"),
        sidebar: rect(".workspace-sidebar"),
        main: rect("main#content"),
        profile: rect(".profile-page, .home-page"),
        innerWidth: content.clientWidth,
        paddingLeft: parseFloat(css.paddingLeft),
        paddingRight: parseFloat(css.paddingRight),
        rootWidth: document.documentElement.clientWidth,
        rootHeight: document.documentElement.scrollHeight,
        viewportHeight: innerHeight,
        rootScroll: scrollY,
        innerOverflow: content.scrollWidth > content.clientWidth,
        outerOverflow: document.documentElement.scrollWidth > innerWidth,
        shadow: getComputedStyle(document.querySelector(".topbar")!).boxShadow,
      };
    });
    measurements.push({ label, ...measured });
    expect(Math.abs(measured.topbar.left)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(measured.topbar.right - measured.viewport),
    ).toBeLessThanOrEqual(1);
    expect(measured.rootWidth).toBe(measured.viewport);
    expect(
      Math.abs(measured.main.right - measured.viewport),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(measured.main.left - (mobile ? 0 : measured.sidebar.right)),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(
        measured.profile.left - measured.main.left - measured.paddingLeft,
      ),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(
        measured.profile.width -
          (measured.innerWidth - measured.paddingLeft - measured.paddingRight),
      ),
    ).toBeLessThanOrEqual(1);
    expect(measured.innerOverflow).toBe(false);
    expect(measured.outerOverflow).toBe(false);
    expect(measured.rootHeight).toBeLessThanOrEqual(measured.viewportHeight);
    expect(measured.rootScroll).toBe(0);
    expect(measured.shadow).not.toBe("none");
  };
  for (const viewport of [
    { width: 1920, height: 1080 },
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    for (const theme of ["light", "dark"] as const) {
      const toggle = page.getByRole("button", {
        name: theme === "light" ? "Activar tema claro" : "Activar tema oscuro",
        exact: true,
      });
      if (await toggle.isVisible()) await toggle.click();
      await main.evaluate((element) => element.scrollTo(0, 0));
      await geometry(`${viewport.width}-${theme}`, viewport.width === 390);
      await page.screenshot({
        path: info.outputPath(`perfil-ancho-${viewport.width}-${theme}.png`),
      });
      const lastControl = main.locator("button, input, a").last();
      await lastControl.scrollIntoViewIfNeeded();
      await expect(lastControl).toBeInViewport();
      await geometry(
        `${viewport.width}-${theme}-final`,
        viewport.width === 390,
      );
      await page.goto("/");
      await expect(
        page.getByRole("heading", { name: "Inicio", exact: true }),
      ).toBeVisible();
      await geometry(
        `inicio-${viewport.width}-${theme}`,
        viewport.width === 390,
      );
      await page.screenshot({
        path: info.outputPath(`inicio-ancho-${viewport.width}-${theme}.png`),
      });
      await page.goto("/profile");
      await expect(
        page.getByRole("heading", {
          name: "Datos personales y contacto laboral",
          exact: true,
        }),
      ).toBeVisible();
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(nav).toBeVisible();
  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    await page.emulateMedia({ reducedMotion });
    for (const name of ["Configuración", "Maestras"]) {
      const trigger = nav.getByRole("button", { name, exact: true });
      await expect(trigger).toHaveCount(1);
      const panelId = (await trigger.getAttribute("aria-controls"))!;
      const panel = page.locator(`#${panelId}`);
      if ((await trigger.getAttribute("aria-expanded")) === "true")
        await trigger.click();
      await expect
        .poll(() =>
          panel.evaluate((element) => getComputedStyle(element).opacity),
        )
        .toBe("0");
      for (const open of [true, false]) {
        const samples = await trigger.evaluate(async (element) => {
          const panel = document.getElementById(
            element.getAttribute("aria-controls")!,
          )!;
          const values: {
            height: number;
            opacity: number;
            animations: number;
          }[] = [];
          const duration = getComputedStyle(panel).transitionDuration;
          const sample = () =>
            values.push({
              height: panel.getBoundingClientRect().height,
              opacity: Number(getComputedStyle(panel).opacity),
              animations: panel.getAnimations().length,
            });
          sample();
          (element as HTMLButtonElement).click();
          const start = performance.now();
          while (performance.now() - start < 280) {
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() => resolve()),
            );
            sample();
          }
          return { duration, values };
        });
        measurements.push({ name, reducedMotion, open, ...samples });
        await expect(trigger).toHaveAttribute("aria-expanded", String(open));
        await expect(panel).toHaveAttribute("aria-hidden", String(!open));
        expect(
          await panel.evaluate((element) => (element as HTMLElement).inert),
        ).toBe(!open);
        const moving = samples.values.some((value) => value.animations > 0);
        expect(moving).toBe(reducedMotion === "no-preference");
        if (reducedMotion === "no-preference") {
          expect(samples.duration).toContain("0.2s");
          expect(
            samples.values.some(
              (value) => value.opacity > 0 && value.opacity < 1,
            ),
          ).toBe(true);
          const heights = samples.values.map((value) => value.height);
          const minimum = Math.min(...heights);
          const maximum = Math.max(...heights);
          expect(maximum - minimum).toBeGreaterThan(2);
          expect(
            heights.some(
              (height) => height > minimum + 1 && height < maximum - 1,
            ),
          ).toBe(true);
        } else expect(samples.duration).toBe("0s");
        if (!open) {
          await panel
            .locator("a")
            .first()
            .evaluate((element) => (element as HTMLElement).focus());
          expect(
            await panel.evaluate((element) =>
              element.contains(document.activeElement),
            ),
          ).toBe(false);
          await trigger.focus();
          await page.keyboard.press("Tab");
          expect(
            await panel.evaluate((element) =>
              element.contains(document.activeElement),
            ),
          ).toBe(false);
        }
      }
    }
  }
  await page
    .getByRole("button", { name: "Colapsar barra lateral", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Expandir barra lateral", exact: true }),
  ).toBeVisible();
  await geometry("1440-colapsado");
  await page.screenshot({ path: info.outputPath("sidebar-colapsado.png") });
  await nav.getByRole("button", { name: "Configuración", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Colapsar barra lateral", exact: true }),
  ).toBeVisible();
  await nav.getByRole("link", { name: "Mi perfil", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileMenu = page.getByRole("button", {
    name: "Abrir menú",
    exact: true,
  });
  await mobileMenu.click();
  await expect(
    nav.getByRole("link", { name: "Inicio", exact: true }),
  ).toBeFocused();
  await page.screenshot({
    path: info.outputPath("sidebar-mobile-abierto.png"),
  });
  await page.keyboard.press("Escape");
  await expect(mobileMenu).toBeFocused();
  await expect(nav).toBeHidden();
  await mobileMenu.click();
  await nav.getByRole("link", { name: "Inicio", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
  await expect(nav).toBeHidden();
  await mobileMenu.click();
  await nav.getByRole("button", { name: "Configuración", exact: true }).click();
  await nav.getByRole("link", { name: "Mi perfil", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Mi perfil", exact: true }),
  ).toBeVisible();
  await expect(nav).toBeHidden();
  await geometry("390-retorno-perfil", true);
  await info.attach("geometria-y-transiciones", {
    body: Buffer.from(JSON.stringify(measurements, null, 2)),
    contentType: "application/json",
  });
});

test("PA-ACC-010 sidebar combinado colapso iconos teclado y resize", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page, "reader");
  const nav = page.getByRole("navigation", { name: "Principal" });
  for (const name of ["Configuración", "Maestras", "ETL", "Reportería"]) {
    const section = nav.getByRole("button", { name, exact: true });
    await section.focus();
    if ((await section.getAttribute("aria-expanded")) === "false")
      await page.keyboard.press("Enter");
    await expect(section).toHaveAttribute("aria-expanded", "true");
  }
  await page.setViewportSize({ width: 1440, height: 600 });
  expect(
    await nav.evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    ),
  ).toBe(true);
  const finalLink = nav.getByRole("link", {
    name: "Reportes Próximamente",
    exact: true,
  });
  await finalLink.focus();
  await expect(finalLink).toBeFocused();
  expect(await nav.evaluate((element) => element.scrollTop > 0)).toBe(true);
  const navBounds = (await nav.boundingBox())!;
  const linkBounds = (await finalLink.boundingBox())!;
  expect(
    linkBounds.y >= navBounds.y &&
      linkBounds.y + linkBounds.height <= navBounds.y + navBounds.height,
  ).toBe(true);
  await page.screenshot({
    path: info.outputPath("sidebar-scroll-1440.png"),
    fullPage: false,
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page
    .getByRole("button", { name: "Colapsar barra lateral", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "Expandir barra lateral", exact: true }),
  ).toBeVisible();
  for (const links of await nav.locator(".sidebar-section-links").all())
    await expect(links).toBeHidden();
  await noOverflow(page);
  await page.screenshot({
    path: info.outputPath("sidebar-colapsado-1440.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileToggle = page.getByRole("button", {
    name: "Abrir menú",
    exact: true,
  });
  await mobileToggle.focus();
  await page.keyboard.press("Enter");
  await expect(nav).toBeVisible();
  await expect(
    nav.getByRole("link", { name: "Inicio", exact: true }),
  ).toBeFocused();
  await noOverflow(page);
  await page.screenshot({
    path: info.outputPath("sidebar-resize-mobile.png"),
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await expect(mobileToggle).toBeFocused();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(
    page.getByRole("button", { name: "Expandir barra lateral", exact: true }),
  ).toBeVisible();
  const masters = nav.getByRole("button", { name: "Maestras", exact: true });
  await masters.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "Colapsar barra lateral", exact: true }),
  ).toBeVisible();
  await expect(masters).toHaveAttribute("aria-expanded", "true");
  expect(
    await nav.evaluate((element) => element.contains(document.activeElement)),
  ).toBe(true);
  await expect(
    nav.getByRole("link", { name: "Catálogo", exact: true }),
  ).toBeVisible();
  await noOverflow(page);
  await page.screenshot({
    path: info.outputPath("sidebar-expandido-1920.png"),
    fullPage: true,
  });
});

test("PA-ACC-010 identidad larga y Rol informativo sin cambiar facultades", async ({
  page,
}, info) => {
  await login(page, "admin_visual");
  const adminMe = await (await page.request.get("/api/v1/auth/me")).json();
  const adminMenu = await openUserMenu(page);
  await expect(
    adminMenu.getByText("Rol: Admin", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  const longName =
    "Responsable de coordinación y seguimiento de operaciones del equipo sintético";
  const csrf = await (await page.request.get("/api/v1/auth/csrf")).json();
  const update = await page.request.patch(
    `/api/v1/users/${fixture.profiles.reader.id}`,
    {
      data: { display_name: longName },
      headers: { "X-CSRFToken": csrf.csrf_token },
    },
  );
  expect(update.status()).toBe(200);
  expect(
    (await (await page.request.get("/api/v1/auth/me")).json()).capabilities,
  ).toEqual(adminMe.capabilities);
  await logoutFromMenu(page);
  await login(page, "reader");
  const before = await (await page.request.get("/api/v1/auth/me")).json();
  for (const width of [1440, 1920, 390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const menu = await openUserMenu(page);
    await expect(menu.getByText(longName, { exact: true })).toBeVisible();
    await expect(
      menu.getByText("Rol: Acceso personalizado", { exact: true }),
    ).toBeVisible();
    const bounds = (await menu.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );
    const name = page.locator(".user-menu-name");
    if (width > 800)
      expect(
        await name.evaluate(
          (element) => element.scrollWidth <= element.clientWidth + 1,
        ),
      ).toBe(true);
    else await expect(page.locator(".user-menu-trigger .avatar")).toBeVisible();
    await noOverflow(page);
    await page.screenshot({
      path: info.outputPath(`identidad-larga-rol-${width}.png`),
      fullPage: true,
    });
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: `Menú de ${longName}`, exact: true }),
    ).toBeFocused();
  }
  expect(
    (await (await page.request.get("/api/v1/auth/me")).json()).capabilities,
  ).toEqual(before.capabilities);
});
