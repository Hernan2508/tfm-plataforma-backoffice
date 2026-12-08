import { test, expect } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { fillSecret, openNavigation } from "../sensitive";
import { usersRoleClosure } from "../users-role-closure";
import { checkIconEdges } from "../master-responsibilities";

const file = process.env.INC001_FIXTURES;
const fixture =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
test.skip(
  !fixture || !process.env.INC001_BASE_URL,
  "Aceptación estable y fixtures propios requeridos",
);

test("Visual favoritos estrella y acciones Usuarios", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(10_000);
  const actor = fixture.team_profiles.admin;
  const target = fixture.profiles.management_target;
  const master = fixture.operational_masters.matriz_unica;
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
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      /\/api\/v1\/(users|masters)/.test(request.url()) &&
      ["POST", "PATCH", "PUT", "DELETE"].includes(request.method())
    )
      writes.push(request.method());
  });
  for (const width of process.env.INC001_VISUAL_WIDTHS === "320"
    ? [320]
    : [1440, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      await page.goto("/");
      const toggle = page.getByRole("button", {
        name: /^Activar tema (claro|oscuro)$/,
      });
      await expect(toggle).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== theme)
        await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const expand = page.getByRole("button", {
        name: "Expandir barra lateral",
        exact: true,
      });
      if (await expand.isVisible()) await expand.click();
      let nav = await openNavigation(page);
      const group = nav.getByRole("button", { name: "Maestras", exact: true });
      if ((await group.getAttribute("aria-expanded")) !== "true")
        await group.click();
      let star = nav.getByRole("button", {
        name: new RegExp(
          `^(Agregar a favoritos|Quitar de favoritos): ${master.name}$`,
        ),
      });
      if ((await star.getAttribute("aria-pressed")) === "true")
        await star.click();
      const outline = await star
        .locator("svg path")
        .first()
        .evaluate((element) => getComputedStyle(element).fill);
      await star.click();
      await expect(star).toHaveAttribute("aria-pressed", "true");
      const selected = await star
        .locator("svg path")
        .first()
        .evaluate((element) => getComputedStyle(element).fill);
      expect(selected).not.toBe("none");
      expect(selected).not.toBe(outline);
      console.log(
        `QA star ${width}-${theme}:`,
        JSON.stringify({ outline, selected }),
      );
      await expect(page.locator(".sidebar-favorites")).toBeVisible();
      await page.screenshot({
        path: info.outputPath(`favoritos-${width}-${theme}.png`),
        animations: "disabled",
      });
      await page.reload();
      await expect(
        page.getByRole("button", { name: /^Menú de / }),
      ).toBeVisible();
      nav = await openNavigation(page);
      await expect(
        nav.getByRole("button", {
          name: `Quitar de favoritos: ${master.name}`,
          exact: true,
        }),
      ).toHaveAttribute("aria-pressed", "true");
      if (width === 1440) {
        await page
          .getByRole("button", { name: "Colapsar barra lateral", exact: true })
          .click();
        await nav
          .getByRole("button", { name: "Maestras", exact: true })
          .click();
        const flyout = page.getByRole("dialog", {
          name: "Maestras",
          exact: true,
        });
        await expect(flyout).toBeInViewport({ ratio: 1 });
        await expect(
          flyout.getByRole("button", {
            name: `Quitar de favoritos: ${master.name}`,
            exact: true,
          }),
        ).toHaveAttribute("aria-pressed", "true");
        await page.screenshot({
          path: info.outputPath(`favoritos-rail-${theme}.png`),
          animations: "disabled",
        });
        await flyout.press("Escape");
      } else
        await page
          .getByRole("button", { name: "Cerrar menú", exact: true })
          .click();
      await page.goto("/users");
      await page
        .getByLabel("Buscar nombre o correo", { exact: true })
        .fill(target.email);
      await page.getByRole("button", { name: "Buscar", exact: true }).click();
      const row = page.locator("tbody tr").filter({ hasText: target.email });
      await expect(row).toHaveCount(1);
      const actions = row.locator(".table-icon-action");
      await expect(actions).toHaveCount(3);
      for (const action of await actions.all()) {
        await action.scrollIntoViewIfNeeded();
        await action.focus();
        await expect(action).toBeInViewport({ ratio: 1 });
        for (const hover of [false, true]) {
          if (hover) await action.hover();
          const color = await action.evaluate((element) => ({
            label: element.getAttribute("aria-label"),
            foreground: getComputedStyle(element.querySelector("svg")!).color,
            background: getComputedStyle(element).backgroundColor,
          }));
          console.log(
            `QA action ${width}-${theme}-${hover}:`,
            JSON.stringify(color),
          );
          expect(color.foreground).toBe("rgb(255, 255, 255)");
          expect(color.background).not.toBe("rgba(0, 0, 0, 0)");
        }
      }
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.screenshot({
        path: info.outputPath(`usuarios-acciones-${width}-${theme}.png`),
        animations: "disabled",
      });
      const legend = page.locator(".table-action-legend");
      await legend.scrollIntoViewIfNeeded();
      for (const sample of await legend
        .locator(".table-action-sample svg")
        .all())
        expect(
          await sample.evaluate((element) => getComputedStyle(element).color),
        ).toBe("rgb(255, 255, 255)");
      await page.screenshot({
        path: info.outputPath(`usuarios-leyenda-${width}-${theme}.png`),
        animations: "disabled",
      });
    }
  }
  expect(writes).toEqual([]);
});

test("Usuarios integrado ayuda permisos fijos y archivo desde fila", async ({
  page,
}, info) => {
  test.setTimeout(240_000);
  test.skip(
    !fixture?.team_profiles,
    "Requiere cohorte propia con roles explícitos",
  );
  await usersRoleClosure(page, info, fixture);
});

test("Tooltips iconos extremos Usuarios Maestras y responsables móvil", async ({
  page,
}, info) => {
  test.skip(
    info.project.name !== "mobile",
    "Recheck visual móvil exclusivamente",
  );
  test.setTimeout(90_000);
  const actor = fixture.team_profiles.admin;
  const target = fixture.profiles.management_target;
  const master = fixture.operational_masters.matriz_unica;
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
  const main = page.locator("main#content");
  const mutations: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      (path.startsWith("/api/v1/users") ||
        path.startsWith("/api/v1/masters")) &&
      ["POST", "PATCH", "PUT", "DELETE"].includes(request.method())
    )
      mutations.push(path);
  });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const theme of ["light", "dark"]) {
      const toggle = page.getByRole("button", {
        name: theme === "light" ? "Activar tema claro" : "Activar tema oscuro",
        exact: true,
      });
      if (await toggle.isVisible()) await toggle.click();
      await page.goto("/users");
      await main
        .getByLabel("Buscar nombre o correo", { exact: true })
        .fill(target.email);
      const searched = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === "/api/v1/users" &&
          url.searchParams.get("search") === target.email
        );
      });
      await main.getByRole("button", { name: "Buscar", exact: true }).click();
      expect((await searched).status()).toBe(200);
      const row = main
        .getByRole("table")
        .locator("tbody tr")
        .filter({ hasText: target.email });
      await expect(row).toHaveCount(1);
      await checkIconEdges(
        page,
        row.locator(".table-icon-action"),
        info,
        `usuarios-${width}-${theme}`,
      );
      await page.goto(`/masters/${master.id}`);
      const masterRow = main
        .locator(".master-year-group[open] tbody tr")
        .first();
      await expect(masterRow).toBeVisible();
      await checkIconEdges(
        page,
        masterRow.locator(".table-icon-action"),
        info,
        `maestras-${width}-${theme}`,
      );
      const trigger = main.getByRole("button", {
        name: "Gestionar responsables",
        exact: true,
      });
      await trigger.click();
      const dialog = page.getByRole("dialog", {
        name: `Responsables de ${master.name}`,
        exact: true,
      });
      await expect(dialog.locator("tbody tr")).toHaveCount(1);
      await checkIconEdges(
        page,
        dialog.locator(".table-icon-action"),
        info,
        `responsables-${width}-${theme}`,
      );
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      await expect(trigger).toBeFocused();
    }
  }
  expect(
    mutations,
    "Recheck tooltip sin altas/bajas, edición ni guardados",
  ).toEqual([]);
});
test("Gestión acceso propuesta archivo restauración permisos y actividad", async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  test.skip(
    !fixture?.access_management,
    "Requiere actor QA con autoridad explícita",
  );
  const actor = fixture.profiles.management_actor;
  const target = fixture.profiles.management_target;
  const setup = fixture.access_management;
  const base = `/api/v1/users/${target.id}`;
  const state = async () => {
    const response = await page.request.get(`${base}/access-management`);
    expect(response.status()).toBe(200);
    return response.json();
  };
  const mutation = (suffix: string) =>
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `${base}${suffix}` &&
        response.request().method() === "POST",
      { timeout: 20_000 },
    );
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
  const initial = await state();
  expect(initial.available_actions).toEqual(
    expect.arrayContaining(["preview", "confirm", "archive"]),
  );
  const destination = initial.manageable_areas.find(
    (item: { area: { id: string } }) => item.area.id === fixture.areas[1].id,
  );
  expect(Boolean(destination), "Área QA de destino administrable").toBe(true);
  const template = initial.role_templates.find(
    (item: { role: string }) => item.role === "operator",
  );
  expect(Array.isArray(template?.delegable_capabilities)).toBe(true);
  expect(new Set(template.delegable_capabilities).size).toBe(
    template.delegable_capabilities.length,
  );
  const resource = destination.resources.find(
    (item: { id: string }) => item.id === setup.destination_resource_id,
  );
  expect(Boolean(resource), "Maestra sintética de destino disponible").toBe(
    true,
  );
  const proposed = [
    ...destination.available_permissions.filter(
      (permission: { capability: string; resource_id: string | null }) =>
        permission.resource_id === null &&
        template.scope_capabilities.includes(permission.capability),
    ),
    ...resource.available_permissions.filter(
      (permission: { capability: string }) =>
        template.resource_capabilities.includes(permission.capability),
    ),
  ].map(
    (permission: {
      capability: string;
      resource_id: string | null;
      delegable: boolean;
    }) => ({
      capability: permission.capability,
      resource_id: permission.resource_id,
      delegable:
        permission.delegable &&
        template.delegable_capabilities.includes(permission.capability),
    }),
  );
  expect(proposed.length).toBeGreaterThan(0);
  const ordered = (values: unknown[]) =>
    values.map((value) => JSON.stringify(value)).sort();
  const main = page.locator("main#content");
  const capture = async (name: string, bottom = false) => {
    const dialog = page.getByRole("dialog");
    if (await dialog.isVisible()) {
      await dialog.locator(".modal-body").evaluate((element, end) => {
        element.scrollTo(0, end ? element.scrollHeight : 0);
      }, bottom);
      expect(
        await dialog.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({ path: info.outputPath(`${name}.png`) });
  };
  await page.goto("/users");
  const light = page.getByRole("button", {
    name: "Activar tema claro",
    exact: true,
  });
  if (await light.isVisible()) await light.click();
  const search = main.getByLabel("Buscar nombre o correo", { exact: true });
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
  const table = main.getByRole("table", {
    name: "Usuarios autorizados",
    exact: true,
  });
  const row = table.locator("tbody tr");
  await expect(row).toHaveCount(1);
  await row.getByRole("button", { name: /^Editar a / }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "Área, rol y accesos", exact: true })
    .click();
  await dialog
    .getByRole("combobox", { name: "Área principal", exact: true })
    .selectOption(fixture.areas[1].id);
  await dialog
    .getByRole("combobox", { name: "Rol organizativo", exact: true })
    .selectOption("operator");
  await dialog
    .getByRole("checkbox", {
      name: setup.destination_resource_name,
      exact: true,
    })
    .check();
  await dialog
    .getByRole("button", { name: "Proponer permisos del rol", exact: true })
    .click();
  expect((await state()).revision).toBe(initial.revision);
  expect((await state()).permissions).toEqual(initial.permissions);
  await dialog
    .getByLabel("Motivo del cambio de acceso", { exact: true })
    .fill("QA propuesta explícita de área y rol");
  await capture("gestion-propuesta-light");
  await capture("gestion-propuesta-final-light", true);
  const previewResponse = mutation("/access-management/preview");
  let release: () => void = () => {};
  let entered: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const pattern = `**${base}/access-management/preview`;
  await page.route(pattern, async (route) => {
    entered();
    await held;
    await route.continue();
  });
  const scroll = await main.evaluate((element) => element.scrollTop);
  try {
    await dialog
      .getByRole("button", {
        name: "Revisar efectos antes de guardar",
        exact: true,
      })
      .click();
    await started;
    await expect(
      dialog.getByRole("button", { name: "Cerrar usuario", exact: true }),
    ).toBeDisabled();
    expect(
      Math.abs((await main.evaluate((element) => element.scrollTop)) - scroll),
    ).toBeLessThanOrEqual(2);
    await expect(row).toHaveCount(1);
    await capture("gestion-preview-carga-light", true);
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
  const previewHttp = await previewResponse;
  expect(previewHttp.status()).toBe(200);
  const body = previewHttp.request().postDataJSON();
  expect(body.expected_revision).toBe(initial.revision);
  expect(body.area_id).toBe(fixture.areas[1].id);
  expect(body.role).toBe("operator");
  expect(ordered(body.permissions)).toEqual(ordered(proposed));
  const preview = await previewHttp.json();
  expect(preview.can_confirm).toBe(true);
  expect(preview.effects.grants_to_revoke.length).toBeGreaterThan(0);
  await expect(
    dialog.getByRole("heading", {
      name: "Revisar efectos del cambio",
      exact: true,
    }),
  ).toBeVisible();
  await capture("gestion-revision-light");
  await capture("gestion-revision-final-light", true);
  await dialog
    .getByRole("checkbox", {
      name: "He revisado el área, el rol, las altas, las bajas y el cierre de sesiones y enlaces.",
      exact: true,
    })
    .check();
  const confirmed = mutation("/access-management/confirm");
  await dialog
    .getByRole("button", {
      name: "Confirmar área, rol y permisos",
      exact: true,
    })
    .click();
  const confirmedHttp = await confirmed;
  expect(confirmedHttp.status()).toBe(200);
  expect(confirmedHttp.request().postDataJSON().plan_hash).toBe(
    preview.plan_hash,
  );
  const after = await state();
  expect(after.primary_area.id).toBe(fixture.areas[1].id);
  expect(
    after.memberships.some(
      (membership: { area: { id: string }; role: string }) =>
        membership.area.id === fixture.areas[1].id &&
        membership.role === "operator",
    ),
  ).toBe(true);
  expect(
    ordered(
      after.permissions.map(
        ({
          capability,
          resource_id,
          delegable,
        }: {
          capability: string;
          resource_id: string | null;
          delegable: boolean;
        }) => ({ capability, resource_id, delegable }),
      ),
    ),
  ).toEqual(ordered(proposed));
  await dialog
    .getByRole("button", { name: "Cerrar usuario", exact: true })
    .click();
  await expect(search).toHaveValue(target.email);
  await expect(row).toHaveCount(1);
  await expect(row.getByRole("button", { name: /^Editar a / })).toBeFocused();
  await page
    .getByRole("button", { name: "Activar tema oscuro", exact: true })
    .click();
  await row.getByRole("button", { name: /^Editar a / }).click();
  await dialog
    .getByRole("button", { name: "Área, rol y accesos", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Eliminar usuario", exact: true })
    .click();
  const archiveForm = dialog.locator(".account-archive-confirmation");
  await archiveForm
    .getByLabel("Motivo de eliminación", { exact: true })
    .fill("QA archivo conserva identidad e historial");
  await archiveForm
    .getByRole("checkbox", {
      name: "Confirmo la retirada de acceso y la conservación del historial.",
      exact: true,
    })
    .check();
  await capture("gestion-archivo-dark", true);
  const archived = mutation("/archive");
  await archiveForm
    .getByRole("button", { name: "Eliminar usuario", exact: true })
    .click();
  const archivedHttp = await archived;
  expect(archivedHttp.status()).toBe(200);
  const archivedUser = await archivedHttp.json();
  expect(Boolean(archivedUser.archived_at)).toBe(true);
  expect(archivedUser.id).toBe(target.id);
  expect((await state()).permissions).toEqual([]);
  await dialog
    .getByRole("button", { name: "Cerrar usuario", exact: true })
    .click();
  await expect(row).toHaveCount(0);
  const archivedFilter = main.getByRole("combobox", {
    name: "Mostrar usuarios",
    exact: true,
  });
  const setArchiveFilter = async (value: string, count: number) => {
    const response = page.waitForResponse(
      (response) => {
        const url = new URL(response.url());
        return (
          url.pathname === "/api/v1/users" &&
          url.searchParams.get("search") === target.email &&
          (url.searchParams.get("archived") ?? "exclude") === value
        );
      },
      { timeout: 15_000 },
    );
    await archivedFilter.selectOption(value);
    expect((await response).status()).toBe(200);
    await expect(row).toHaveCount(count);
  };
  await setArchiveFilter("all", 1);
  await setArchiveFilter("only", 1);
  await capture("gestion-filtro-archivados-dark");
  await row.getByRole("button", { name: /^Ver detalle de / }).click();
  await dialog
    .getByRole("button", { name: "Gestionar área, rol y accesos", exact: true })
    .click();
  await dialog
    .getByLabel("Motivo de restauración", { exact: true })
    .fill("QA restauración pendiente sin permisos anteriores");
  await dialog
    .getByRole("checkbox", {
      name: "Confirmo la restauración por invitación.",
      exact: true,
    })
    .check();
  const restored = mutation("/reactivate");
  await dialog
    .getByRole("button", { name: "Restaurar por invitación", exact: true })
    .click();
  const restoredHttp = await restored;
  expect(restoredHttp.status()).toBe(200);
  const restoredUser = await restoredHttp.json();
  expect(restoredUser.status).toBe("pending");
  expect(restoredUser.archived_at).toBeNull();
  expect((await state()).permissions).toEqual([]);
  await dialog
    .getByRole("button", { name: "Cerrar usuario", exact: true })
    .click();
  await expect(row).toHaveCount(0);
  await setArchiveFilter("exclude", 1);
  await expect(row.getByText("Pendiente", { exact: true })).toBeVisible();
  await page.goto("/capabilities");
  const assigned = main.locator("section.card").filter({
    has: page.getByRole("heading", {
      name: "Permisos por módulo",
      exact: true,
    }),
  });
  await expect(assigned).toBeVisible();
  await assigned
    .getByRole("combobox", { name: "Área", exact: true })
    .selectOption(fixture.scopes[1]);
  await assigned
    .getByRole("combobox", { name: "Filtrar por persona", exact: true })
    .selectOption(target.id);
  const grants = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/capability-grants" &&
      new URL(response.url()).searchParams.get("user_id") === target.id,
    { timeout: 15_000 },
  );
  await assigned.getByRole("button", { name: "Filtrar", exact: true }).click();
  const grantsHttp = await grants;
  expect(grantsHttp.status()).toBe(200);
  expect((await grantsHttp.json()).count).toBe(0);
  await expect(
    main.getByText("No hay permisos asignados que coincidan con este filtro.", {
      exact: true,
    }),
  ).toBeVisible();
  await capture("gestion-permisos-restaurado-dark");
  await main.getByRole("tab", { name: "Áreas y roles", exact: true }).click();
  await capture("gestion-permisos-areas-roles-dark");
  await main
    .getByRole("tab", { name: "Permisos por módulo", exact: true })
    .click();
  await expect(
    assigned.getByRole("combobox", {
      name: "Filtrar por persona",
      exact: true,
    }),
  ).toHaveValue(target.id);
  await page.goto("/audit");
  await main
    .getByRole("combobox", { name: "Acción", exact: true })
    .selectOption("account.archive");
  await main
    .getByRole("combobox", { name: "Persona del resumen", exact: true })
    .selectOption(actor.id);
  const archiveHistory = page.waitForResponse(
    (response) => {
      const url = new URL(response.url());
      return (
        url.pathname === "/api/v1/access-events" &&
        url.searchParams.get("action") === "account.archive" &&
        url.searchParams.get("user_id") === actor.id
      );
    },
    { timeout: 15_000 },
  );
  await main
    .getByRole("button", { name: "Aplicar filtros", exact: true })
    .click();
  const historyResponse = await archiveHistory;
  expect(historyResponse.status()).toBe(200);
  const retainedEvents = await historyResponse.json();
  expect(
    retainedEvents.results.some(
      (event: { account_id: string; action: string }) =>
        event.account_id === target.id && event.action === "account.archive",
    ),
  ).toBe(true);
  const history = main.getByRole("table", {
    name: "Registro de actividad",
    exact: true,
  });
  const activityButton = history
    .getByRole("button", { name: /^Ver detalle de / })
    .first();
  await expect(activityButton).toBeEnabled();
  await activityButton.click();
  const activity = page.getByRole("dialog", {
    name: "Detalle de actividad",
    exact: true,
  });
  await expect(
    activity.getByText(target.display_name, { exact: true }),
  ).toBeVisible();
  await expect(
    activity.getByRole("button", {
      name: "Cerrar detalle de actividad",
      exact: true,
    }),
  ).toBeFocused();
  await capture("gestion-actividad-modal-dark");
  await page.keyboard.press("Escape");
  await expect(activityButton).toBeFocused();
});

test("PA-ACC-010 cuentas legibles con scroll interno Tab ArrowRight y detalle", async ({
  page,
}) => {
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
  await (
    await openNavigation(page)
  )
    .getByRole("link", { name: "Cuentas", exact: true })
    .click();
  const table = page.getByRole("table", { name: "Cuentas autorizadas" });
  await expect(table).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  const pending = table.getByText("Pendiente", { exact: true });
  await expect(pending).toHaveCount(1);
  expect(
    await pending.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getClientRects().length;
    }),
  ).toBe(1);
  await page.screenshot({
    path: test.info().outputPath("cuentas.png"),
    fullPage: true,
  });

  const region = page.getByRole("region", {
    name: "Tabla de cuentas, con desplazamiento horizontal",
    exact: true,
  });
  await page.getByRole("button", { name: "Buscar", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(region).toBeFocused();
  const dimensions = await region.evaluate((element) => ({
    left: element.scrollLeft,
    overflow: element.scrollWidth > element.clientWidth,
  }));
  if (dimensions.overflow) {
    await page.keyboard.press("ArrowRight");
    await expect
      .poll(() => region.evaluate((element) => element.scrollLeft))
      .toBeGreaterThan(dimensions.left);
  }
  await page.keyboard.press("Tab");
  const detail = table.getByRole("button").first();
  await expect(detail).toBeFocused();
  await page.screenshot({
    path: test.info().outputPath("cuentas-detalle-foco.png"),
    fullPage: true,
  });
  // El desplazamiento nativo puede animarse después de adquirir el foco.
  try {
    await expect
      .poll(() =>
        detail.evaluate((element) => {
          const container = element
            .closest('[role="region"]')!
            .getBoundingClientRect();
          const button = element.getBoundingClientRect();
          return (
            button.left >= container.left && button.right <= container.right
          );
        }),
      )
      .toBe(true);
  } catch {
    const geometry = await detail.evaluate((element) => {
      const region = element.closest('[role="region"]') as HTMLElement;
      const container = region.getBoundingClientRect();
      const button = element.getBoundingClientRect();
      return {
        region: {
          left: container.left,
          right: container.right,
          width: container.width,
        },
        button: { left: button.left, right: button.right, width: button.width },
        scrollLeft: region.scrollLeft,
        clientWidth: region.clientWidth,
        scrollWidth: region.scrollWidth,
      };
    });
    throw new Error(
      "Geometría de foco no estabilizada: " + JSON.stringify(geometry),
    );
  }
  await page.screenshot({
    path: test.info().outputPath("cuentas-detalle-visible.png"),
    fullPage: true,
  });
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Detalle de cuenta", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/users\/[0-9a-f-]+$/i);
});
