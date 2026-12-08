import { test, expect, type Page } from "@playwright/test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  fillSecret,
  logoutFromMenu,
  openNavigation,
  openUserMenu,
  textContrastSample,
} from "../sensitive";

const file = process.env.INC001_FIXTURES;
const fixture =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
test.skip(
  !fixture?.avatars || !process.env.INC001_BASE_URL,
  "Requiere Configuración estable y avatares sintéticos locales",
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

async function captureThemes(
  page: Page,
  info: { outputPath: (name: string) => string },
  view: string,
) {
  const keepInboxOpen = view.startsWith("campana-");
  const preserveAllTab =
    keepInboxOpen &&
    (await page
      .getByRole("tab", { name: "Todas", exact: true })
      .getAttribute("aria-selected")) === "true";
  const ensureInboxOpen = async () => {
    const inbox = page.getByRole("dialog", {
      name: "Notificaciones",
      exact: true,
    });
    if (keepInboxOpen && !(await inbox.isVisible()))
      await page
        .getByRole("button", { name: "Notificaciones", exact: true })
        .click();
    if (keepInboxOpen) await expect(inbox).toBeVisible();
    if (preserveAllTab)
      await inbox.getByRole("tab", { name: "Todas", exact: true }).click();
  };
  for (const theme of ["light", "dark"] as const) {
    const button = page.getByRole("button", {
      name: theme === "dark" ? "Activar tema oscuro" : "Activar tema claro",
      exact: true,
    });
    if (await button.isVisible()) await button.click();
    await ensureInboxOpen();
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: info.outputPath(`${view}-${theme}-viewport.png`),
      fullPage: false,
    });
    await page.screenshot({
      path: info.outputPath(`${view}-${theme}.png`),
      fullPage: true,
    });
  }
  await page
    .getByRole("button", { name: "Activar tema claro", exact: true })
    .click();
  await ensureInboxOpen();
}

async function uploadPhoto(page: Page) {
  await page.getByLabel("Elegir foto", { exact: true }).setInputFiles({
    name: "qa-avatar.png",
    mimeType: "image/png",
    buffer: Buffer.from(fixture.avatars.png, "base64"),
  });
  const response = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === "/api/v1/profile/photo" &&
      r.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "Guardar foto", exact: true }).click();
  expect((await response).status()).toBe(200);
  await expect(page.locator("header .avatar img")).toBeVisible();
}

async function expectCircularAvatar(page: Page) {
  const avatar = page.locator("header .avatar");
  const geometry = await avatar.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const css = getComputedStyle(element);
    const circular = [
      css.borderTopLeftRadius,
      css.borderTopRightRadius,
      css.borderBottomLeftRadius,
      css.borderBottomRightRadius,
    ].every((radius) =>
      radius.endsWith("%")
        ? parseFloat(radius) >= 50
        : parseFloat(radius) >= Math.min(rect.width, rect.height) / 2,
    );
    return {
      width: rect.width,
      height: rect.height,
      circular,
      overflow: css.overflow,
    };
  });
  expect(Math.abs(geometry.width - geometry.height)).toBeLessThanOrEqual(1);
  expect(geometry.circular).toBe(true);
  expect(geometry.overflow).toBe("hidden");
}

async function expectPersistentNotice(
  page: Page,
  count: number,
  unread: number,
  kind?: string,
) {
  const response = await page.request.get("/api/v1/notifications");
  expect(response.status()).toBe(200);
  const notifications = await response.json();
  expect(notifications.count).toBe(count);
  expect(notifications.unread_count).toBe(unread);
  if (kind) expect(notifications.results[0].kind).toBe(kind);
  await expect(page.locator(".toast")).toHaveCount(0);
  const bell = page.getByRole("button", {
    name: "Notificaciones",
    exact: true,
  });
  const badge = bell.locator(".notifications-count");
  if (unread) await expect(badge).toHaveText(String(unread));
  else await expect(badge).toHaveCount(0);
  await bell.click();
  const inbox = page.getByRole("dialog", {
    name: "Notificaciones",
    exact: true,
  });
  await expect(inbox).toBeVisible();
  await expect(
    inbox.getByRole("tab", { name: "Pendientes", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(inbox.locator(".notifications-toolbar")).toContainText(
    `${unread} avisos · ${unread} sin leer`,
  );
  await expect(inbox.locator(".notifications-history li")).toHaveCount(
    Math.min(unread, 20),
  );
  await inbox.getByRole("tab", { name: "Todas", exact: true }).click();
  await expect(inbox.locator(".notifications-toolbar")).toContainText(
    `${count} avisos · ${unread} sin leer`,
  );
  await expect(inbox.locator(".notifications-history li")).toHaveCount(
    Math.min(count, 20),
  );
  if (kind)
    await expect(
      inbox.getByText(notifications.results[0].title, { exact: true }).first(),
    ).toBeVisible();
  await inbox
    .getByRole("button", { name: "Cerrar notificaciones", exact: true })
    .click();
  await expect(inbox).not.toBeVisible();
  return notifications;
}

test("Usuarios áreas y roles emparejados controles y nombres de configuración", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  test.skip(
    !fixture?.areas,
    "Requiere áreas y membresías de la cohorte propia",
  );
  await login(page, "users_multi");
  const visibleAreas = fixture.areas.slice(0, 2);
  const hiddenArea = fixture.areas[2];
  const meResponse = await page.request.get("/api/v1/auth/me");
  expect(meResponse.status()).toBe(200);
  const me = await meResponse.json();
  expect(me.user.area_memberships).toEqual([
    { area: visibleAreas[0], role: "administrator" },
    { area: visibleAreas[1], role: "viewer" },
  ]);
  expect(me.scopes.map((scope: { name: string }) => scope.name).sort()).toEqual(
    visibleAreas.map((area: { name: string }) => area.name).sort(),
  );
  const targetResponse = await page.request.get(
    `/api/v1/users/${fixture.profiles.reader.id}`,
  );
  expect(targetResponse.status()).toBe(200);
  const target = await targetResponse.json();
  expect(target.area_memberships).toEqual([
    { area: visibleAreas[0], role: "operator" },
    { area: visibleAreas[1], role: null },
  ]);
  expect(JSON.stringify(target.area_memberships)).not.toContain(hiddenArea.id);
  const nullResponse = await page.request.get(
    `/api/v1/users/${fixture.profiles.editor.id}`,
  );
  expect(nullResponse.status()).toBe(200);
  expect((await nullResponse.json()).area_memberships).toEqual([
    { area: visibleAreas[0], role: null },
  ]);
  const main = page.locator("main#content");
  const styles: unknown[] = [];
  const capture = async (name: string) => {
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(
      await main.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    await page.screenshot({ path: info.outputPath(`${name}.png`) });
  };
  await page.goto("/users");
  const search = main.getByLabel("Buscar nombre o correo", { exact: true });
  const table = main.getByRole("table", {
    name: "Usuarios autorizados",
    exact: true,
  });
  await expect(
    table.getByRole("columnheader", { name: "Área", exact: true }),
  ).toBeVisible();
  await expect(
    table.getByRole("columnheader", { name: "Rol", exact: true }),
  ).toBeVisible();
  const areaFilter = main.getByRole("combobox", { name: "Área", exact: true });
  for (const area of visibleAreas)
    await expect(
      areaFilter.getByRole("option", { name: area.name, exact: true }),
    ).toHaveCount(1);
  await search.fill(target.email);
  const filtered = page.waitForResponse(
    (response) => {
      const url = new URL(response.url());
      return (
        url.pathname === "/api/v1/users" &&
        url.searchParams.get("search") === target.email
      );
    },
    { timeout: 15_000 },
  );
  await main.getByRole("button", { name: "Buscar", exact: true }).click();
  expect((await filtered).status()).toBe(200);
  const row = table.locator("tbody tr");
  await expect(row).toHaveCount(1);
  await expect(row.locator('[data-label="Área"] li')).toHaveText(
    visibleAreas.map((area: { name: string }) => area.name),
  );
  await expect(row.locator('[data-label="Rol"] li')).toHaveText([
    `${visibleAreas[0].name}: Operador`,
    `${visibleAreas[1].name}: Sin rol asignado`,
  ]);
  for (const [index, area] of visibleAreas.entries()) {
    const label = row.locator(".membership-area-label").nth(index);
    await expect(label).toHaveText(`${area.name}:`);
    await expect(label).toBeVisible();
  }
  await expect(main.getByText(hiddenArea.name, { exact: false })).toHaveCount(
    0,
  );
  const eye = row.getByRole("button", { name: /^Ver detalle de / });
  const pencil = row.getByRole("button", { name: /^Editar a / });
  for (const theme of ["light", "dark"] as const) {
    const toggle = page.getByRole("button", {
      name: theme === "light" ? "Activar tema claro" : "Activar tema oscuro",
      exact: true,
    });
    if (await toggle.isVisible()) await toggle.click();
    await eye.scrollIntoViewIfNeeded();
    const colors: string[] = [];
    for (const control of [eye, pencil]) {
      await page.mouse.move(0, 0);
      const base = await control.evaluate((element) => {
        const css = getComputedStyle(element);
        return { color: css.color, background: css.backgroundColor };
      });
      colors.push(base.color);
      await expect(control.locator("svg")).toBeVisible();
      expect(await textContrastSample(control)).toBeGreaterThanOrEqual(4.5);
      await control.hover();
      await expect
        .poll(() =>
          control.evaluate(
            (element) => getComputedStyle(element).backgroundColor,
          ),
        )
        .not.toBe(base.background);
      expect(await textContrastSample(control)).toBeGreaterThanOrEqual(4.5);
      styles.push({ theme, ...base });
    }
    expect(colors[0]).not.toBe(colors[1]);
    await eye.focus();
    await page.keyboard.press("Tab");
    await expect(pencil).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(eye).toBeFocused();
    expect(
      await eye.evaluate((element) => getComputedStyle(element).outlineStyle),
    ).not.toBe("none");
    await capture(`areas-usuarios-${theme}`);
    await eye.click();
    const detail = page.getByRole("dialog", {
      name: "Detalle de usuario",
      exact: true,
    });
    const pairs = detail.getByRole("list", { name: "Área y rol", exact: true });
    await expect(pairs.getByRole("listitem")).toHaveCount(2);
    for (const [index, role] of ["Operador", "Sin rol asignado"].entries()) {
      const pair = pairs.getByRole("listitem").nth(index);
      await expect(pair).toContainText(visibleAreas[index].name);
      await expect(pair).toContainText(role);
    }
    await capture(`areas-detalle-${theme}`);
    await page.keyboard.press("Escape");
    await expect(eye).toBeFocused();
    await pencil.click();
    const editor = page.getByRole("dialog", {
      name: "Editar usuario",
      exact: true,
    });
    await expect(editor.getByLabel("Nombres", { exact: true })).toBeVisible();
    await expect(editor.getByLabel("Apellidos", { exact: true })).toBeVisible();
    await capture(`areas-edicion-${theme}`);
    await editor.getByRole("button", { name: "Cancelar", exact: true }).click();
    await expect(pencil).toBeFocused();
  }
  await page.goto("/permissions");
  const ownPairs = main.getByRole("list", {
    name: "Mis áreas y roles",
    exact: true,
  });
  await expect(ownPairs.getByRole("listitem")).toHaveCount(2);
  for (const [index, role] of ["Administrador", "Visor"].entries()) {
    await expect(ownPairs.getByRole("listitem").nth(index)).toContainText(
      visibleAreas[index].code,
    );
    await expect(ownPairs.getByRole("listitem").nth(index)).toContainText(role);
  }
  const menu = await openUserMenu(page);
  const menuPairs = menu.getByRole("list", { name: "Área y rol", exact: true });
  await expect(menuPairs.getByRole("listitem")).toHaveCount(2);
  for (const area of visibleAreas)
    await expect(menuPairs).toContainText(area.name);
  await capture("areas-perfil-menu-dark");
  await page.keyboard.press("Escape");
  expect(
    await (await page.request.get("/api/v1/profile")).json(),
  ).not.toHaveProperty("area_memberships");
  for (const [path, name] of [
    ["/capabilities", "permisos"],
    ["/audit", "actividad"],
  ]) {
    await page.goto(path);
    const filter = main.getByRole("combobox", { name: "Área", exact: true });
    await expect(filter).toHaveCount(1);
    for (const area of visibleAreas)
      await expect(
        filter.getByRole("option", { name: area.name, exact: true }),
      ).toHaveCount(1);
    await expect(main.getByText(hiddenArea.name, { exact: false })).toHaveCount(
      0,
    );
    await capture(`areas-${name}-dark`);
  }
  writeFileSync(
    info.outputPath("areas-estilos-acciones.json"),
    JSON.stringify(styles, null, 2),
  );
});

test("Usuarios modal detalle editar conserva filtros página foco y nombres", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  test.skip(
    !fixture?.directory_search,
    "Requiere cohorte propia de Usuarios paginada",
  );
  const multiple = info.project.name === "mobile";
  await login(page, multiple ? "users_multi" : "admin_visual");
  await page.goto("/users");
  const main = page.locator("main#content");
  const table = main.getByRole("table", {
    name: "Usuarios autorizados",
    exact: true,
  });
  const search = main.getByLabel("Buscar nombre o correo", { exact: true });
  const status = main.getByLabel("Estado", { exact: true });
  const scopeFilter = main.getByRole("combobox", {
    name: "Acceso autorizado",
    exact: true,
  });
  await expect(scopeFilter).toHaveCount(multiple ? 1 : 0);
  await expect(
    table.getByRole("columnheader", { name: "Acceso autorizado", exact: true }),
  ).toHaveCount(multiple ? 1 : 0);
  await search.fill(fixture.directory_search);
  await status.selectOption("active");
  if (multiple) await scopeFilter.selectOption(fixture.scopes[0]);
  const filtered = page.waitForResponse(
    (response) => {
      const url = new URL(response.url());
      return (
        url.pathname === "/api/v1/users" &&
        url.searchParams.get("search") === fixture.directory_search &&
        url.searchParams.get("page") === "1"
      );
    },
    { timeout: 15_000 },
  );
  await main.getByRole("button", { name: "Buscar", exact: true }).click();
  expect((await filtered).status()).toBe(200);
  const nextPage = page.waitForResponse(
    (response) => {
      const url = new URL(response.url());
      return (
        url.pathname === "/api/v1/users" &&
        url.searchParams.get("search") === fixture.directory_search &&
        url.searchParams.get("page") === "2"
      );
    },
    { timeout: 15_000 },
  );
  await main.getByRole("button", { name: "Siguiente", exact: true }).click();
  const pageData = await (await nextPage).json();
  expect(pageData.count).toBe(31);
  expect(pageData.results.length).toBeGreaterThan(0);
  const target = pageData.results[0];
  expect(target.email).toContain(`qa-directory-${fixture.run_id}-`);
  const row = table
    .locator("tbody tr")
    .filter({ has: page.getByText(target.email, { exact: true }) });
  const eye = row.getByRole("button", { name: /^Ver detalle de / });
  const pencil = row.getByRole("button", { name: /^Editar a / });
  await expect(row).toHaveCount(1);
  await expect(eye.locator("svg")).toBeVisible();
  await expect(pencil.locator("svg")).toBeVisible();
  await eye.scrollIntoViewIfNeeded();
  const originalEmails = await table
    .locator('tbody [data-label="Correo"]')
    .allTextContents();
  const listState = async (scroll: number) => {
    await expect(search).toHaveValue(fixture.directory_search);
    await expect(status).toHaveValue("active");
    if (multiple) await expect(scopeFilter).toHaveValue(fixture.scopes[0]);
    await expect(main.locator(".pagination")).toContainText(
      "Página 2 · 31 resultados",
    );
    expect(
      await table.locator('tbody [data-label="Correo"]').allTextContents(),
    ).toEqual(originalEmails);
    expect(
      Math.abs((await main.evaluate((element) => element.scrollTop)) - scroll),
    ).toBeLessThanOrEqual(2);
  };
  const capture = async (name: string) => {
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const modal = page.getByRole("dialog");
    const box = (await modal.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(
      await modal.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    await page.screenshot({ path: info.outputPath(`${name}.png`) });
  };
  for (const theme of ["light", "dark"] as const) {
    const toggle = page.getByRole("button", {
      name: theme === "light" ? "Activar tema claro" : "Activar tema oscuro",
      exact: true,
    });
    if (await toggle.isVisible()) await toggle.click();
    await eye.scrollIntoViewIfNeeded();
    const scroll = await main.evaluate((element) => element.scrollTop);
    await eye.click();
    await expect(page).toHaveURL(new RegExp(`/users/${target.id}$`));
    const detail = page.getByRole("dialog", {
      name: "Detalle de usuario",
      exact: true,
    });
    await expect(
      detail.getByText(target.email, { exact: true }).first(),
    ).toBeVisible();
    await expect(
      detail.getByRole("button", { name: "Cerrar usuario", exact: true }),
    ).toBeFocused();
    await detail
      .locator("footer")
      .getByRole("button", { name: "Cerrar", exact: true })
      .focus();
    await page.keyboard.press("Tab");
    await expect(
      detail.getByRole("button", { name: "Cerrar usuario", exact: true }),
    ).toBeFocused();
    await capture(`usuarios-detalle-${theme}`);
    if (theme === "light") await page.keyboard.press("Escape");
    else
      await detail
        .locator("footer")
        .getByRole("button", { name: "Cerrar", exact: true })
        .click();
    await expect(detail).not.toBeVisible();
    await expect(eye).toBeFocused();
    await listState(scroll);
  }
  await pencil.scrollIntoViewIfNeeded();
  const editScroll = await main.evaluate((element) => element.scrollTop);
  await pencil.click();
  const editor = page.getByRole("dialog", {
    name: "Editar usuario",
    exact: true,
  });
  const names = editor.getByLabel("Nombres", { exact: true });
  const surnames = editor.getByLabel("Apellidos", { exact: true });
  await expect(names).toHaveValue(target.first_name);
  await expect(surnames).toHaveValue(target.last_name);
  await names.fill("Edición QA descartada");
  await editor.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(editor.getByRole("alert")).toContainText(
    "Tienes cambios sin guardar",
  );
  await editor
    .getByRole("button", { name: "Seguir aquí", exact: true })
    .click();
  await expect(names).toHaveValue("Edición QA descartada");
  await page.keyboard.press("Escape");
  await editor
    .getByRole("button", { name: "Descartar cambios y salir", exact: true })
    .click();
  await expect(editor).not.toBeVisible();
  await expect(pencil).toBeFocused();
  await listState(editScroll);
  await pencil.click();
  await expect(names).toHaveValue(target.first_name);
  const changed = { first_name: target.first_name, last_name: "Persona ZZ" };
  await names.fill(changed.first_name);
  await surnames.fill(changed.last_name);
  await capture("usuarios-edicion-dark");
  let release: () => void = () => {};
  let entered: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const pattern = `**/api/v1/users/${target.id}`;
  await page.route(pattern, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    entered();
    await held;
    await route.continue();
  });
  const saved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1/users/${target.id}` &&
      response.request().method() === "PATCH",
    { timeout: 15_000 },
  );
  try {
    expect(
      await editor
        .locator("form")
        .evaluate((form) => (form as HTMLFormElement).checkValidity()),
    ).toBe(true);
    await editor
      .getByRole("button", { name: "Guardar cambios", exact: true })
      .click();
    await started;
    await expect(
      editor.getByRole("button", { name: "Cerrar usuario", exact: true }),
    ).toBeDisabled();
    await expect(
      editor.getByRole("button", { name: "Cancelar", exact: true }),
    ).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(editor).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/users/${target.id}$`));
    await capture("usuarios-patch-pendiente-dark");
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
  const savedResponse = await saved;
  expect(savedResponse.status()).toBe(200);
  expect(savedResponse.request().postDataJSON()).toEqual(changed);
  const detail = page.getByRole("dialog", {
    name: "Detalle de usuario",
    exact: true,
  });
  await expect(
    detail.getByRole("heading", {
      name: `${changed.first_name} ${changed.last_name}`,
      exact: true,
    }),
  ).toBeVisible();
  const persisted = await page.request.get(`/api/v1/users/${target.id}`);
  expect(persisted.status()).toBe(200);
  expect(await persisted.json()).toMatchObject(changed);
  await detail
    .getByRole("button", { name: "Cerrar usuario", exact: true })
    .click();
  await expect(pencil).toBeFocused();
  await expect(
    row.getByText(`${changed.first_name} ${changed.last_name}`, {
      exact: true,
    }),
  ).toBeVisible();
  await listState(editScroll);
  await page.screenshot({
    path: info.outputPath("usuarios-lista-persistida-dark.png"),
  });
  await page.goto(`/users/${target.id}`);
  await expect(detail).toBeVisible();
  await expect(
    detail.getByRole("heading", {
      name: `${changed.first_name} ${changed.last_name}`,
      exact: true,
    }),
  ).toBeVisible();
  await detail
    .getByRole("button", { name: "Cerrar usuario", exact: true })
    .click();
  await expect(page).toHaveURL(/\/users$/);
  await expect(table).toBeVisible();
});

test("Configuración perfil opcionales edad ciudad foto y modal unificado", async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  await login(page, "reader");
  await page.goto("/profile");
  const names = { first_name: "Ana María QA", last_name: "Ramírez Sintética" };
  const initial = await (
    await page.request.get("/api/v1/notifications")
  ).json();
  let count = initial.count,
    unread = initial.unread_count;
  const card = page.locator(".profile-details");
  for (const optional of [
    { age: 37, city: "Ciudad QA sintética" },
    { age: null, city: null },
  ]) {
    await page
      .getByRole("button", { name: "Editar mi perfil", exact: true })
      .click();
    const modal = page.getByRole("dialog", {
      name: "Editar mi perfil",
      exact: true,
    });
    await modal.getByLabel("Nombres", { exact: true }).fill(names.first_name);
    await modal.getByLabel("Apellidos", { exact: true }).fill(names.last_name);
    await modal
      .getByLabel("Edad (opcional)", { exact: true })
      .fill(optional.age === null ? "" : String(optional.age));
    await modal
      .getByLabel("Ciudad (opcional)", { exact: true })
      .fill(optional.city ?? "");
    await expect(
      modal.getByLabel("Edad (opcional)", { exact: true }),
    ).not.toHaveAttribute("required");
    await expect(
      modal.getByLabel("Ciudad (opcional)", { exact: true }),
    ).not.toHaveAttribute("required");
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/v1/profile" &&
        response.request().method() === "PATCH",
    );
    await modal
      .getByRole("button", { name: "Guardar mi perfil", exact: true })
      .click();
    expect((await saved).status()).toBe(200);
    await expect(modal).toHaveCount(0);
    expect(
      await (await page.request.get("/api/v1/profile")).json(),
    ).toMatchObject({ ...names, ...optional });
    await expectPersistentNotice(page, ++count, ++unread, "profile.updated");
    await page.reload();
    await expect(card).toContainText(names.first_name);
    await expect(
      page.getByRole("heading", {
        name: "Datos personales y contacto laboral",
        exact: true,
      }),
    ).toHaveCount(1);
  }
  for (const kind of ["png", "jpeg"] as const) {
    await page.getByLabel("Elegir foto", { exact: true }).setInputFiles({
      name: `qa-perfil.${kind}`,
      mimeType: kind === "png" ? "image/png" : "image/jpeg",
      buffer: Buffer.from(fixture.avatars[kind], "base64"),
    });
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/v1/profile/photo" &&
        response.request().method() === "PUT",
    );
    await page
      .getByRole("button", { name: "Guardar foto", exact: true })
      .click();
    expect((await saved).status()).toBe(200);
    await expect(page.locator(".profile-photo-current img")).toBeVisible();
    await expectPersistentNotice(
      page,
      ++count,
      ++unread,
      "profile.photo.updated",
    );
  }
  await captureThemes(page, info, "perfil-opcionales-modal");
  const deleted = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/profile/photo" &&
      response.request().method() === "DELETE",
  );
  await page
    .getByRole("button", { name: "Eliminar foto", exact: true })
    .click();
  expect((await deleted).status()).toBe(204);
  await expectPersistentNotice(
    page,
    ++count,
    ++unread,
    "profile.photo.removed",
  );
});
test("Configuración perfil nombres obligatorios identidad larga foto real errores y retirada con una sesión", async ({
  page,
}, info) => {
  test.setTimeout(60_000);
  await login(page, "reader");
  const initialNotifications = await (
    await page.request.get("/api/v1/notifications")
  ).json();
  let noticeCount = initialNotifications.count;
  let unreadCount = initialNotifications.unread_count;
  await page.goto("/profile");
  await expect(
    page.getByRole("heading", { name: "Mi perfil", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Editar mi perfil", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Editar mi perfil", exact: true })
    .click();
  await expect(
    page.getByText("El correo no se modifica desde tu perfil.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Correo", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("combobox", { name: /estado|permisos/i }),
  ).toHaveCount(0);
  const firstName = "Ana María Alejandra Josefina Catalina de las Pruebas";
  const lastName = "Ramírez Fernández de la Validación Sintética Extendida";
  const identity = `${firstName} ${lastName}`;
  const names = page.getByLabel("Nombres", { exact: true });
  const surnames = page.getByLabel("Apellidos", { exact: true });
  await expect(names).toHaveAttribute("required", "");
  await expect(surnames).toHaveAttribute("required", "");
  await expect(
    page.getByRole("textbox", { name: "Nombre visible", exact: true }),
  ).toHaveCount(0);
  await names.fill(firstName);
  await surnames.fill(lastName);
  const saved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/profile" &&
      response.request().method() === "PATCH",
  );
  await page
    .getByRole("button", { name: "Guardar mi perfil", exact: true })
    .click();
  const savedResponse = await saved;
  expect(savedResponse.status()).toBe(200);
  expect(savedResponse.request().postDataJSON()).toMatchObject({
    first_name: firstName,
    last_name: lastName,
  });
  await expect(page.locator(".profile-details")).toContainText(firstName);
  expect(
    (await (await page.request.get("/api/v1/profile")).json()).display_name,
  ).toBe(identity);
  await expect(
    page.getByRole("button", { name: `Menú de ${identity}`, exact: true }),
  ).toBeVisible();
  await expectPersistentNotice(
    page,
    ++noticeCount,
    ++unreadCount,
    "profile.updated",
  );
  const menuTrigger = page.getByRole("button", {
    name: `Menú de ${identity}`,
    exact: true,
  });
  await expect(menuTrigger).toBeVisible();
  const triggerStyle = await menuTrigger.evaluate((element) => {
    const css = getComputedStyle(element);
    return {
      background: css.backgroundColor,
      borders: [
        css.borderTopWidth,
        css.borderRightWidth,
        css.borderBottomWidth,
        css.borderLeftWidth,
      ],
      borderColors: [
        css.borderTopColor,
        css.borderRightColor,
        css.borderBottomColor,
        css.borderLeftColor,
      ],
    };
  });
  expect(["rgba(0, 0, 0, 0)", "transparent"]).toContain(
    triggerStyle.background,
  );
  expect(
    triggerStyle.borders.every(
      (border, index) =>
        parseFloat(border) === 0 ||
        ["rgba(0, 0, 0, 0)", "transparent"].includes(
          triggerStyle.borderColors[index],
        ),
    ),
  ).toBe(true);
  const menu = await openUserMenu(page);
  await expect(menu.getByText(identity, { exact: true })).toBeVisible();
  const menuBounds = await menu.boundingBox();
  expect(menuBounds).toBeTruthy();
  expect(menuBounds!.x).toBeGreaterThanOrEqual(0);
  expect(menuBounds!.x + menuBounds!.width).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
  await page.keyboard.press("Escape");
  await expect(menu).not.toBeVisible();
  const picker = page.getByLabel("Elegir foto", { exact: true });
  await expect(
    page.getByText("Seleccionar archivo", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Ningún archivo seleccionado", { exact: true }),
  ).toBeVisible();
  const grid = await page
    .locator(".profile-main-grid > .card")
    .evaluateAll((cards) =>
      cards.map((card) => {
        const r = card.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      }),
    );
  expect(grid).toHaveLength(2);
  if (info.project.name === "desktop") {
    expect(Math.abs(grid[0].top - grid[1].top)).toBeLessThan(2);
    expect(grid[0].right).toBeLessThan(grid[1].left);
  } else {
    expect(grid[1].top).toBeGreaterThanOrEqual(grid[0].bottom);
  }
  for (const kind of ["png", "jpeg", "jpeg"]) {
    const chooserPromise = page.waitForEvent("filechooser");
    await picker.click();
    await (
      await chooserPromise
    ).setFiles({
      name: `qa-avatar.${kind}`,
      mimeType: `image/${kind}`,
      buffer: Buffer.from(fixture.avatars[kind], "base64"),
    });
    await expect(page.locator(".photo-file-name")).toHaveText(
      `qa-avatar.${kind}`,
    );
    await expect(
      page.getByRole("img", {
        name: "Vista previa del recorte cuadrado de tu foto",
        exact: true,
      }),
    ).toBeVisible();
    const uploaded = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/v1/profile/photo" &&
        response.request().method() === "PUT",
    );
    await page
      .getByRole("button", { name: "Guardar foto", exact: true })
      .click();
    expect((await uploaded).status()).toBe(200);
    const photo = page.locator("header .avatar img");
    await expect(photo).toBeVisible();
    await expect
      .poll(() =>
        photo.evaluate(
          (element) =>
            (element as HTMLImageElement).complete &&
            (element as HTMLImageElement).naturalWidth > 0,
        ),
      )
      .toBe(true);
    await expectCircularAvatar(page);
    await expectPersistentNotice(
      page,
      ++noticeCount,
      ++unreadCount,
      "profile.photo.updated",
    );
  }
  await page
    .getByRole("button", { name: "Editar mi perfil", exact: true })
    .click();
  await page.getByLabel("Nombres", { exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Apellidos", { exact: true })).toBeFocused();
  await page
    .getByRole("dialog", { name: "Editar mi perfil", exact: true })
    .getByRole("button", { name: "Cancelar", exact: true })
    .click();
  await captureThemes(page, info, "mi-perfil");
  await page
    .locator(".profile-main-grid")
    .screenshot({ path: info.outputPath("perfil-datos-foto.png") });
  const beforeInvalid = await (
    await page.request.get("/api/v1/profile")
  ).json();
  await picker.setInputFiles({
    name: "qa-invalid.png",
    mimeType: "image/png",
    buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"),
  });
  const invalid = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/profile/photo" &&
      response.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "Guardar foto", exact: true }).click();
  expect((await invalid).status()).toBe(400);
  await expect(page.getByRole("alert")).toBeVisible();
  await expectPersistentNotice(page, noticeCount, unreadCount);
  expect(
    (await (await page.request.get("/api/v1/profile")).json()).photo_updated_at,
  ).toBe(beforeInvalid.photo_updated_at);
  await page.screenshot({
    path: info.outputPath("perfil-foto-error.png"),
    fullPage: true,
  });
  const removed = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/profile/photo" &&
      response.request().method() === "DELETE",
  );
  await page
    .getByRole("button", { name: "Eliminar foto", exact: true })
    .click();
  expect((await removed).status()).toBe(204);
  const savedNotifications = await expectPersistentNotice(
    page,
    ++noticeCount,
    ++unreadCount,
    "profile.photo.removed",
  );
  await expect(page.locator("header .avatar img")).toHaveCount(0);
  await expectCircularAvatar(page);
  await expect(page.locator("header .avatar")).toHaveText(/^[A-ZÁÉÍÓÚÑ]{1,2}$/);
  await expect(
    page.getByRole("button", { name: "Eliminar foto", exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Mi perfil", exact: true }),
  ).toBeVisible();
  expect(await expectPersistentNotice(page, noticeCount, unreadCount)).toEqual(
    savedNotifications,
  );
  await page
    .getByRole("button", { name: "Notificaciones", exact: true })
    .click();
  const inbox = page.getByRole("dialog", {
    name: "Notificaciones",
    exact: true,
  });
  await expect(inbox).toBeVisible();
  await captureThemes(page, info, "campana-sin-leer");
  const firstNotice = inbox.locator(".notifications-history li").first();
  const readOne = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        `/api/v1/notifications/${savedNotifications.results[0].id}` &&
      response.request().method() === "PATCH",
  );
  await firstNotice
    .getByRole("button", { name: "Marcar como leída", exact: true })
    .click();
  const one = await readOne;
  expect(one.status()).toBe(200);
  expect(one.request().postDataJSON()).toEqual({ is_read: true });
  expect((await one.json()).unread_count).toBe(--unreadCount);
  await expect(inbox.locator(".notifications-history li")).toHaveCount(
    unreadCount,
  );
  await expect(
    inbox.getByText(savedNotifications.results[0].title, { exact: true }),
  ).toHaveCount(0);
  await inbox.getByRole("tab", { name: "Todas", exact: true }).click();
  await expect(inbox.locator(".notifications-history li")).toHaveCount(
    noticeCount,
  );
  await expect(firstNotice.getByText("Leída", { exact: true })).toBeVisible();
  const readAll = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/notifications/read-all" &&
      response.request().method() === "POST",
  );
  await inbox
    .getByRole("button", { name: "Marcar todas como leídas", exact: true })
    .click();
  const all = await readAll;
  expect(all.status()).toBe(200);
  expect(all.request().postDataJSON()).toEqual({});
  expect(await all.json()).toEqual({
    updated_count: unreadCount,
    unread_count: 0,
  });
  unreadCount = 0;
  await expect(inbox.getByText("Sin leer", { exact: true })).toHaveCount(0);
  await expect(page.locator(".notifications-count")).toHaveCount(0);
  await captureThemes(page, info, "campana-leidas");
  await inbox.getByRole("tab", { name: "Pendientes", exact: true }).click();
  await expect(inbox.locator(".notifications-history li")).toHaveCount(0);
  await expect(
    inbox.getByText("No tienes notificaciones pendientes", { exact: true }),
  ).toBeVisible();
  await captureThemes(page, info, "campana-pendientes-vacia");
  await inbox
    .getByRole("button", { name: "Cerrar notificaciones", exact: true })
    .click();
  await page.goto("/profile");
  await page
    .getByRole("button", { name: "Editar mi perfil", exact: true })
    .click();
  await page
    .getByLabel("Ciudad (opcional)", { exact: true })
    .fill("QA aviso posterior a lectura");
  const afterReadAll = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/profile" &&
      response.request().method() === "PATCH",
  );
  await page
    .getByRole("button", { name: "Guardar mi perfil", exact: true })
    .click();
  expect((await afterReadAll).status()).toBe(200);
  const finalNotifications = await expectPersistentNotice(
    page,
    ++noticeCount,
    ++unreadCount,
    "profile.updated",
  );
  await logoutFromMenu(page);
  await expect(
    page.getByRole("heading", { name: "Inicia sesión", exact: true }),
  ).toBeVisible();
  await login(page, "reader");
  expect(await expectPersistentNotice(page, noticeCount, unreadCount)).toEqual(
    finalNotifications,
  );
  await logoutFromMenu(page);
  await expect(
    page.getByRole("heading", { name: "Inicia sesión", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".profile-details")).toHaveCount(0);
});

test("Configuración Usuarios Permisos Actividad filtros y detalle con una sesión", async ({
  page,
}, info) => {
  test.setTimeout(60_000);
  await login(page, "admin_visual");
  await page.goto("/profile");
  await uploadPhoto(page);
  await (
    await openNavigation(page)
  )
    .getByRole("link", { name: "Usuarios", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Usuarios", exact: true }),
  ).toBeVisible();
  await page.getByText("Invitar usuario", { exact: true }).click();
  const invitation = page.locator("form").filter({
    has: page.getByRole("button", { name: "Enviar invitación", exact: true }),
  });
  const email = `qa-config-${randomUUID()}@acceptance.test`;
  await invitation
    .getByLabel("Nombres", { exact: true })
    .fill("Invitada Sintética");
  await invitation
    .getByLabel("Apellidos", { exact: true })
    .fill("Validación Configuración");
  await invitation.getByLabel("Correo de prueba", { exact: true }).fill(email);
  await invitation
    .getByLabel("Área de acceso", { exact: true })
    .selectOption(fixture.scopes[0]);
  const created = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/users" &&
      response.request().method() === "POST",
  );
  await invitation
    .getByRole("button", { name: "Enviar invitación", exact: true })
    .click();
  const createdResponse = await created;
  expect(createdResponse.status()).toBe(201);
  expect(createdResponse.request().postDataJSON()).toEqual({
    email,
    scope_id: fixture.scopes[0],
    first_name: "Invitada Sintética",
    last_name: "Validación Configuración",
  });
  const account = await createdResponse.json();
  expect(account.status).toBe("pending");
  expect(account.display_name).toBe(
    "Invitada Sintética Validación Configuración",
  );
  const mailpit = process.env.INC001_MAILPIT_URL;
  expect(
    Boolean(
      mailpit &&
      ["127.0.0.1", "localhost"].includes(new URL(mailpit).hostname) &&
      new URL(mailpit).protocol === "http:",
    ),
  ).toBe(true);
  await expect
    .poll(
      async () => {
        const response = await page.request.get(
          `${mailpit}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`,
        );
        if (!response.ok()) return false;
        const inbox = await response.json();
        for (const message of inbox.messages ?? []) {
          const detail = await (
            await page.request.get(`${mailpit}/api/v1/message/${message.ID}`)
          ).json();
          if (
            (detail.Text ?? "").includes("/invitations/accept") &&
            (detail.Text ?? "").includes("#token=")
          )
            return true;
        }
        return false;
      },
      { timeout: 20_000, intervals: [250, 500, 1000] },
    )
    .toBe(true);
  const cards = page.getByRole("group", {
    name: "Totales de usuarios",
    exact: true,
  });
  const data = await (await page.request.get("/api/v1/users/summary")).json();
  const directory = page.getByRole("table", {
    name: "Usuarios autorizados",
    exact: true,
  });
  await expect(directory.locator("tbody tr").first()).toBeVisible();
  const activeBadge = directory
    .locator('.semantic-badge[data-tone="success"]')
    .first();
  const inactiveBadge = directory
    .locator('.semantic-badge[data-tone="neutral"]')
    .first();
  await expect(activeBadge).toHaveText("Activo");
  await expect(inactiveBadge).toHaveText("Inactivo");
  await expect(activeBadge.locator("svg")).toBeVisible();
  await expect(inactiveBadge.locator("svg")).toBeVisible();
  await expect(
    directory.locator(".account-detail-button svg").first(),
  ).toBeVisible();
  await directory.screenshot({
    path: info.outputPath("usuarios-estados-iconos.png"),
    style: ".topbar, .workspace-sidebar { visibility: hidden !important; }",
  });
  for (const [label, key] of [
    ["Todos", "total"],
    ["Activos", "active"],
    ["Pendientes de activar", "pending"],
    ["Inactivos", "inactive"],
  ])
    await expect(
      cards
        .getByRole("button", { name: new RegExp(`^${label}`) })
        .locator("strong"),
    ).toHaveText(data[key].toLocaleString("es-PE"));
  await page
    .getByLabel("Buscar nombre o correo", { exact: true })
    .fill(fixture.profiles.reader.email);
  const filtered = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/users/summary" &&
      new URL(response.url()).searchParams.get("search") ===
        fixture.profiles.reader.email,
  );
  let releaseUsers: () => void = () => {};
  let usersStarted: () => void = () => {};
  const usersPending = new Promise<void>((resolve) => {
    releaseUsers = resolve;
  });
  const usersIntercepted = new Promise<void>((resolve) => {
    usersStarted = resolve;
  });
  const heldRoutes = new Set<string>();
  const usersPattern = "**/api/v1/users**";
  await page.route(usersPattern, async (route) => {
    const url = new URL(route.request().url());
    if (
      !["/api/v1/users", "/api/v1/users/summary"].includes(url.pathname) ||
      url.searchParams.get("search") !== fixture.profiles.reader.email
    )
      return route.continue();
    heldRoutes.add(url.pathname);
    if (heldRoutes.size === 2) usersStarted();
    await usersPending;
    await route.continue();
  });
  const usersPositions = async () => {
    const scroll = await page.evaluate(() => window.scrollY);
    const searchBox = await page
      .getByLabel("Buscar nombre o correo", { exact: true })
      .boundingBox();
    const summaryBox = await cards.boundingBox();
    expect(searchBox && summaryBox).toBeTruthy();
    return [searchBox!, summaryBox!].map((box) => ({
      top: box.y + scroll,
      height: box.height,
    }));
  };
  try {
    const before = await usersPositions();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: info.outputPath("usuarios-filtro-antes-viewport.png"),
    });
    await page.getByRole("button", { name: "Buscar", exact: true }).click();
    await usersIntercepted;
    await expect(cards).toBeVisible();
    await expect(directory).toBeVisible();
    await expect(directory.locator("tbody tr").first()).toBeVisible();
    await expect(
      page.getByLabel("Buscar nombre o correo", { exact: true }),
    ).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Buscar", exact: true }),
    ).toBeEnabled();
    const during = await usersPositions();
    during.forEach((box, index) => {
      expect(Math.abs(box.top - before[index].top)).toBeLessThanOrEqual(2);
      expect(Math.abs(box.height - before[index].height)).toBeLessThanOrEqual(
        2,
      );
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: info.outputPath("usuarios-filtro-durante-viewport.png"),
    });
  } finally {
    releaseUsers();
    await page.unrouteAll({ behavior: "wait" });
  }
  expect((await filtered).status()).toBe(200);
  await expect(
    cards.getByRole("button", { name: /^Todos/ }).locator("strong"),
  ).toHaveText("1");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: info.outputPath("usuarios-filtro-despues-viewport.png"),
  });
  await cards.getByRole("button", { name: /^Activos/ }).click();
  await expect(cards.getByRole("button", { name: /^Activos/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    cards.getByRole("button", { name: /^Todos/ }).locator("strong"),
  ).toHaveText("1");
  await expect(
    page.getByRole("table", { name: "Usuarios autorizados", exact: true }),
  ).toBeVisible();
  if (info.project.name === "desktop") {
    const geometry = await page
      .getByRole("table", { name: "Usuarios autorizados", exact: true })
      .evaluate((table) => {
        const rect = table.getBoundingClientRect();
        const container = table.parentElement!;
        const bounds = container.getBoundingClientRect();
        const actions = Array.from(table.querySelectorAll("button,a")).map(
          (action) => {
            const r = action.getBoundingClientRect();
            return { left: r.left, right: r.right, width: r.width };
          },
        );
        return {
          left: rect.left,
          right: rect.right,
          containerLeft: bounds.left,
          containerRight: bounds.right,
          clientWidth: container.clientWidth,
          scrollWidth: container.scrollWidth,
          actions,
          viewport: window.innerWidth,
        };
      });
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
    expect(geometry.right).toBeLessThanOrEqual(geometry.containerRight + 1);
    expect(geometry.right).toBeLessThanOrEqual(geometry.viewport);
    expect(geometry.actions.length).toBeGreaterThan(0);
    for (const action of geometry.actions) {
      expect(action.width).toBeGreaterThan(0);
      expect(action.left).toBeGreaterThanOrEqual(geometry.containerLeft);
      expect(action.right).toBeLessThanOrEqual(geometry.containerRight + 1);
    }
  }
  await page.screenshot({
    path: info.outputPath("usuarios-filtrados-resumen.png"),
    fullPage: true,
  });
  await captureThemes(page, info, "usuarios");
  await (
    await openNavigation(page)
  )
    .getByRole("link", { name: "Permisos", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Permisos", exact: true }),
  ).toBeVisible();
  const me = await (await page.request.get("/api/v1/auth/me")).json();
  const source = me.capabilities.find(
    (grant: { capability: string; delegable: boolean }) =>
      grant.capability === "accounts.read" && grant.delegable,
  );
  expect(source).toBeTruthy();
  await page
    .getByLabel("Acción disponible", { exact: true })
    .selectOption(source.id);
  await expect(page.locator(".permission-explanation")).toContainText(
    "área de acceso seleccionada",
  );
  await page
    .getByLabel("Buscar destinatario por nombre o correo", { exact: true })
    .fill(fixture.profiles.empty.email);
  const recipient = page.getByLabel("Persona que recibirá el permiso", {
    exact: true,
  });
  await expect(
    recipient.locator(`option[value="${fixture.profiles.empty.id}"]`),
  ).toContainText(fixture.profiles.empty.display_name);
  await recipient.selectOption(fixture.profiles.empty.id);
  const assignment = page.locator("form").filter({ has: recipient });
  await assignment
    .getByLabel("Motivo", { exact: true })
    .fill("Prueba sintética de delegación y retirada");
  await page
    .getByLabel("Puede asignar este permiso a otras personas", { exact: true })
    .check();
  const granted = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === "/api/v1/capability-grants" &&
      r.request().method() === "POST",
  );
  await assignment
    .getByRole("button", { name: "Asignar permiso", exact: true })
    .click();
  const grantResponse = await granted;
  expect(grantResponse.status()).toBe(201);
  const grant = await grantResponse.json();
  expect(grant.user_id).toBe(fixture.profiles.empty.id);
  expect(grant.scope_id).toBe(source.scope_id);
  expect(grant.delegable).toBe(true);
  await page
    .getByLabel("Buscar persona por nombre o correo", { exact: true })
    .fill(fixture.profiles.empty.email);
  const personFilter = page.getByLabel("Filtrar por persona", { exact: true });
  await expect(
    personFilter.locator(`option[value="${fixture.profiles.empty.id}"]`),
  ).toContainText(fixture.profiles.empty.email);
  await personFilter.selectOption(fixture.profiles.empty.id);
  await page.getByRole("button", { name: "Filtrar", exact: true }).click();
  const card = page
    .locator("article.grant")
    .filter({ hasText: fixture.profiles.empty.display_name });
  await expect(card).toHaveCount(1);
  await expect(
    card.getByText("Puede asignarlo a otras personas", { exact: true }),
  ).toBeVisible();
  await captureThemes(page, info, "permisos");
  await card.getByText("Retirar permiso", { exact: true }).click();
  await card
    .getByLabel("Motivo", { exact: true })
    .fill("Fin de la prueba sintética");
  await card
    .getByLabel("Confirmo que quiero retirar este permiso", { exact: true })
    .check();
  const revoked = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname ===
        `/api/v1/capability-grants/${grant.id}/revoke` &&
      r.request().method() === "POST",
  );
  await card
    .getByRole("button", { name: "Confirmar retirada", exact: true })
    .click();
  expect((await revoked).status()).toBe(204);
  await expect(card).toHaveCount(0);
  await (
    await openNavigation(page)
  )
    .getByRole("link", { name: "Actividad", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Actividad", exact: true }),
  ).toBeVisible();
  const actionList = page.locator(".activity-action-list").getByRole("button");
  await expect(actionList).toHaveCount(6);
  const allActions = page.getByRole("button", {
    name: "Ver todas las acciones",
    exact: true,
  });
  await expect(allActions).toHaveAttribute("aria-expanded", "false");
  await allActions.click();
  await expect.poll(() => actionList.count()).toBeGreaterThan(6);
  const fewerActions = page.getByRole("button", {
    name: "Ver menos",
    exact: true,
  });
  await expect(fewerActions).toHaveAttribute("aria-expanded", "true");
  await fewerActions.click();
  await expect(actionList).toHaveCount(6);
  await expect(allActions).toHaveAttribute("aria-expanded", "false");
  const activity = page.getByRole("table", {
    name: "Registro de actividad",
    exact: true,
  });
  await expect(activity).toBeVisible();
  await activity.getByText("Ver detalle", { exact: true }).first().click();
  await expect(
    activity.getByText("Código de acción", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    activity.getByText("Código de resultado", { exact: true }).first(),
  ).toBeVisible();
  await page.screenshot({
    path: info.outputPath("actividad-detalle.png"),
    fullPage: true,
  });
  await captureThemes(page, info, "actividad");
  const queries: { route: string; params: string }[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      ["/api/v1/access-events", "/api/v1/access-events/summary"].includes(
        url.pathname,
      )
    ) {
      const params = new URLSearchParams(url.search);
      params.delete("page");
      params.sort();
      queries.push({ route: url.pathname, params: params.toString() });
    }
  });
  const noMatch = `no-person-${fixture.run_id}`;
  await page
    .getByLabel("Buscar persona por nombre", { exact: true })
    .fill(noMatch);
  const activitySummary = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/access-events/summary" &&
      new URL(response.url()).searchParams.get("search") === noMatch,
  );
  const activityList = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/access-events" &&
      new URL(response.url()).searchParams.get("search") === noMatch,
  );
  await page
    .getByRole("button", { name: "Aplicar filtros", exact: true })
    .click();
  expect((await (await activitySummary).json()).total).toBe(0);
  expect((await (await activityList).json()).results).toEqual([]);
  await expect(
    page.getByText("No encontramos actividad con estos filtros.", {
      exact: true,
    }),
  ).toBeVisible();
  expect(queries.length).toBeGreaterThanOrEqual(2);
  expect(new Set(queries.map((item) => item.params)).size).toBe(1);
  for (const item of queries) {
    expect(new URLSearchParams(item.params).has("since")).toBe(true);
    expect(new URLSearchParams(item.params).has("until")).toBe(true);
  }
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page
    .getByRole("button", { name: "Restablecer filtros", exact: true })
    .click();
  for (const view of ["Usuarios", "Actividad", "Usuarios"]) {
    await (
      await openNavigation(page)
    )
      .getByRole("link", { name: view, exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: view, exact: true }),
    ).toBeVisible();
    if (view === "Usuarios") {
      await expect(
        page.getByRole("group", { name: "Totales de usuarios", exact: true }),
      ).toBeVisible();
      await expect(
        page
          .getByRole("table", { name: "Usuarios autorizados", exact: true })
          .locator("tbody tr")
          .first(),
      ).toBeVisible();
    } else {
      await expect(
        page.getByRole("group", {
          name: "Resultados de actividad",
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page
          .getByRole("table", { name: "Registro de actividad", exact: true })
          .locator("tbody tr")
          .first(),
      ).toBeVisible();
    }
  }
});
