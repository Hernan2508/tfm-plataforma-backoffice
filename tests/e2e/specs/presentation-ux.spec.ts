import { test, expect, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { fillSecret, logoutFromMenu } from "../sensitive";
import {
  checkTableResize,
  checkActionGeometry,
  checkVisiblePresentationColumn,
  checkSavedSearchLimitAndRestore,
  checkCollapsedFilterFocus,
  checkDiagnosticIdentity,
} from "../table-presentation-focus";
const path = process.env.INC001_FIXTURES;
const fixture =
  path && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
test.skip(
  !fixture?.notification_groups_qa || !process.env.INC001_BASE_URL,
  "Requiere cohorte propia actual y aceptación estable",
);

async function login(page: Page, actor: { email: string; password: string }) {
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

test("Actividad visual paginacion contenida y tactil", async ({
  page,
}, info) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(10_000);
  await login(page, fixture.team_profiles.admin);
  await page.goto("/audit");
  await expect(
    page.locator(".activity-record-body tbody tr").first(),
  ).toBeVisible();
  const pagination = page.locator(".activity-pagination-slot .pagination");
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
    for (const theme of ["light", "dark"]) {
      const toggle = page.getByRole("button", {
        name: /^Activar tema (claro|oscuro)$/,
      });
      await expect(toggle).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== theme)
        await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const resultBadges = page.locator(
        '.activity-record-body td[data-label="Resultado"] .semantic-badge',
      );
      await resultBadges.first().scrollIntoViewIfNeeded();
      const badgeMetrics = await resultBadges.evaluateAll((elements) =>
        elements.map((element) => {
          const badge = element.getBoundingClientRect();
          const cell = element.closest("td")!.getBoundingClientRect();
          const lines = Array.from(element.childNodes)
            .filter(
              (node) =>
                node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
            )
            .flatMap((node) => {
              const range = document.createRange();
              range.selectNodeContents(node);
              return Array.from(range.getClientRects()).map((rect) => ({
                x: rect.x,
                right: rect.right,
                top: rect.top,
              }));
            });
          return {
            text: element.textContent?.trim(),
            x: badge.x,
            right: badge.right,
            cellX: cell.x,
            cellRight: cell.right,
            lines: lines.length,
            textContained: lines.every(
              (line) => line.x >= badge.left && line.right <= badge.right,
            ),
          };
        }),
      );
      console.log(
        `QA Activity badges ${width}-${theme}:`,
        JSON.stringify(badgeMetrics),
      );
      await page.screenshot({
        path: info.outputPath(`actividad-resultado-${width}-${theme}.png`),
        animations: "disabled",
      });
      for (const badge of badgeMetrics) {
        expect(badge.lines, badge.text).toBe(1);
        expect(badge.x).toBeGreaterThanOrEqual(badge.cellX);
        expect(badge.right).toBeLessThanOrEqual(badge.cellRight);
        expect(badge.textContained).toBe(true);
      }
      await pagination.scrollIntoViewIfNeeded();
      const geometry = await pagination.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const card = element.closest("section")!.getBoundingClientRect();
        return {
          x: rect.x,
          right: rect.right,
          width: rect.width,
          overflow: element.scrollWidth > element.clientWidth,
          card: { x: card.x, right: card.right },
          buttons: Array.from(element.querySelectorAll("button")).map(
            (button) => {
              const box = button.getBoundingClientRect();
              const range = document.createRange();
              range.selectNodeContents(button);
              return {
                text: button.textContent,
                x: box.x,
                right: box.right,
                top: box.top,
                bottom: box.bottom,
                width: box.width,
                height: box.height,
                lines: range.getClientRects().length,
              };
            },
          ),
        };
      });
      console.log(
        `QA Activity pagination ${width}-${theme}:`,
        JSON.stringify(geometry),
      );
      await page.screenshot({
        path: info.outputPath(`actividad-paginacion-${width}-${theme}.png`),
        animations: "disabled",
      });
      expect(geometry.overflow).toBe(false);
      expect(geometry.x).toBeGreaterThanOrEqual(geometry.card.x);
      expect(geometry.right).toBeLessThanOrEqual(geometry.card.right);
      expect(geometry.buttons).toHaveLength(2);
      for (const button of geometry.buttons) {
        expect(button.x).toBeGreaterThanOrEqual(geometry.x);
        expect(button.right).toBeLessThanOrEqual(geometry.right);
        expect(button.x).toBeGreaterThanOrEqual(0);
        expect(button.right).toBeLessThanOrEqual(width);
        expect(button.top).toBeGreaterThanOrEqual(0);
        expect(button.bottom).toBeLessThanOrEqual(page.viewportSize()!.height);
        if (width === 320) {
          expect(button.width).toBeGreaterThanOrEqual(44);
          expect(button.height).toBeGreaterThanOrEqual(44);
        }
        expect(button.lines).toBe(1);
      }
    }
  }
});

test("Presentacion focal tablas filtros diagnosticos avisos e Inicio", async ({
  page,
}, info) => {
  test.setTimeout(150_000);
  page.setDefaultTimeout(10_000);
  if (info.project.name === "mobile")
    await page.setViewportSize({ width: 320, height: 844 });
  const actor = fixture.team_profiles.admin,
    second = fixture.profiles.users_multi;
  const target = fixture.profiles.management_target,
    master = fixture.operational_masters.matriz_unica;
  await login(page, actor);
  const main = page.locator("main#content");
  const notificationWrites: string[] = [];
  page.on("request", (request) => {
    if (
      /\/api\/v1\/notifications/.test(request.url()) &&
      request.method() !== "GET"
    )
      notificationWrites.push(request.method());
  });
  for (const theme of process.env.INC001_PRESENTATION_PHASE === "isolation"
    ? []
    : ["light", "dark"]) {
    await page.goto("/");
    const toggle = page.getByRole("button", {
      name: /^Activar tema (claro|oscuro)$/,
    });
    await expect(toggle).toBeVisible();
    if ((await page.locator("html").getAttribute("data-theme")) !== theme)
      await toggle.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    if (!(
      process.env.INC001_PRESENTATION_PHASE === "editor" && theme === "light"
    )) {
      const home = page.locator(".home-personalization");
      await home.locator("summary").click();
      await home
        .getByRole("button", { name: "Mover Maestras arriba", exact: true })
        .click();
      await home
        .getByRole("checkbox", { name: "Mostrar Maestras", exact: true })
        .uncheck();
      await expect(page.locator(".home-links a[href='/masters']")).toHaveCount(
        0,
      );
      await home.locator("summary").scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath(`home-personalizacion-${theme}.png`),
        animations: "disabled",
      });
      await page.reload();
      await expect(page.locator(".home-links a[href='/masters']")).toHaveCount(
        0,
      );
      await home.locator("summary").click();
      await home
        .getByRole("button", { name: "Restablecer Inicio", exact: true })
        .click();
      await expect(
        page.locator(".home-links a[href='/masters']"),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "Ayuda de esta página", exact: true })
        .click();
      const help = page.getByRole("dialog", { name: /^Ayuda · / });
      await expect(help.locator(".workspace-quick-guide")).not.toHaveAttribute(
        "open",
        "",
      );
      await help.getByText("Guía rápida opcional", { exact: true }).click();
      await expect(help.locator(".workspace-quick-guide ol")).toBeVisible();
      await page.screenshot({
        path: info.outputPath(`guia-${theme}.png`),
        animations: "disabled",
      });
      await help.press("Escape");
      await page
        .getByRole("button", { name: "Notificaciones", exact: true })
        .click();
      const notices = page.getByRole("dialog", {
        name: "Notificaciones",
        exact: true,
      });
      for (const label of ["Hoy", "Ayer", "Anteriores"])
        await expect(
          notices.getByRole("heading", { name: label, exact: true }),
        ).toBeVisible();
      await page.screenshot({
        path: info.outputPath(`notificaciones-Lima-${theme}.png`),
        animations: "disabled",
      });
      await notices
        .getByRole("button", { name: "Cerrar notificaciones", exact: true })
        .click();
      expect(notificationWrites).toEqual([]);

      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const usersPath = (url: URL) => url.pathname === "/api/v1/users";
      await page.route(
        usersPath,
        async (route) => {
          await gate;
          await route.continue();
        },
        { times: 1 },
      );
      try {
        await page.goto("/users");
        await expect(
          page.locator(".presentation-skeleton").first(),
        ).toBeVisible();
      } finally {
        release();
      }
      const table = main.locator("table").first();
      await expect(table.locator("tbody tr").first()).toBeVisible();
      await checkCollapsedFilterFocus(page, "Filtros de usuarios");
      const search = main.getByLabel("Buscar nombre o correo", { exact: true });
      await search.fill(target.email);
      await main.getByRole("button", { name: "Buscar", exact: true }).click();
      await expect(table.locator("tbody tr")).toHaveCount(1);
      await checkTableResize(page, table, "Identidad");
      await checkActionGeometry(page, table);
      await checkVisiblePresentationColumn(page, table, "Rol");
      await checkSavedSearchLimitAndRestore(
        page,
        async () => {
          await search.fill("QA sin coincidencia");
          await main
            .getByRole("button", { name: "Buscar", exact: true })
            .click();
        },
        async () => {
          await expect(search).toHaveValue(target.email);
          await expect(table.locator("tbody tr")).toHaveCount(1);
        },
      );
      await page.screenshot({
        path: info.outputPath(`usuarios-presentacion-${theme}.png`),
        animations: "disabled",
      });
      await table
        .locator("tbody tr")
        .first()
        .locator("td")
        .first()
        .scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath(`usuarios-filas-${theme}.png`),
        animations: "disabled",
      });
      const denyUsers = async (route: import("@playwright/test").Route) =>
        route.fulfill({
          status: 403,
          json: { code: "forbidden", message: "QA acceso retirado" },
        });
      await page.route(usersPath, denyUsers, { times: 1 });
      const denied = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/v1/users" &&
          response.status() === 403,
      );
      await search.fill(target.display_name);
      await main.getByRole("button", { name: "Buscar", exact: true }).click();
      await denied;
      await expect(main.getByText(target.email, { exact: true })).toHaveCount(
        0,
      );
      await page.screenshot({
        path: info.outputPath(`usuarios-403-retira-datos-${theme}.png`),
        animations: "disabled",
      });

      await page.goto("/audit");
      await expect(
        main.getByRole("columnheader", { name: "Acción", exact: true }),
      ).toBeVisible();
      await checkCollapsedFilterFocus(page, "Filtros de actividad");
      const activityTable = main.locator("table").last();
      await checkVisiblePresentationColumn(page, activityTable, "Resultado");
      const actorSearch = main.getByLabel("Buscar persona por nombre", {
        exact: true,
      });
      const selectedActor = main.getByRole("combobox", {
        name: "Persona del resumen",
        exact: true,
      });
      await selectedActor.selectOption(actor.id);
      await actorSearch.fill(actor.display_name);
      await main
        .getByRole("button", { name: "Aplicar filtros", exact: true })
        .click();
      await checkSavedSearchLimitAndRestore(
        page,
        async () => {
          await actorSearch.fill("QA sin coincidencia");
          await main
            .getByRole("button", { name: "Aplicar filtros", exact: true })
            .click();
        },
        async () => {
          await expect(actorSearch).toHaveValue(actor.display_name);
          await expect(selectedActor).toHaveValue(actor.id);
        },
      );
      await page.screenshot({
        path: info.outputPath(`actividad-presentacion-${theme}.png`),
        animations: "disabled",
      });
      await activityTable.locator("tbody tr").first().scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath(`actividad-filas-${theme}.png`),
        animations: "disabled",
      });
    }

    await page.goto(`/masters/${master.id}`);
    const versions = main.locator(".master-versions-table").first();
    await expect(versions.locator("tbody tr").first()).toBeVisible();
    await checkTableResize(page, versions, "Nombre");
    await versions
      .locator("tbody tr")
      .filter({ hasText: "Octubre 2026" })
      .getByRole("button", { name: "Editar", exact: true })
      .click();
    const previewReady = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith("/imports") &&
        response.request().method() === "POST",
    );
    await page
      .getByRole("dialog", { name: "Editar fuente registrada", exact: true })
      .getByRole("button", { name: "Preparar edición de fuente", exact: true })
      .click();
    const previewResponse = await previewReady;
    expect(previewResponse.status()).toBe(201);
    const preview = await previewResponse.json();
    await expect(main.locator(".master-grid tbody tr")).toHaveCount(4);
    const rowsResponse = await page.request.get(
      `/api/v1${new URL(page.url()).pathname}/rows`,
    );
    expect(rowsResponse.status()).toBe(200);
    const rows = (await rowsResponse.json()).results;
    const field = preview.schema.fields.find(
      (item: { source_name: string }) => item.source_name === "Motivo",
    );
    const row = rows.find((item: { diagnostics: { field_ids: string[] }[] }) =>
      item.diagnostics.some((issue) => issue.field_ids.includes(field.id)),
    );
    expect(row).toBeTruthy();
    const rowNumber =
      rows.findIndex((item: { id: string }) => item.id === row.id) + 1;
    await main.locator(".master-grid-tools summary").click();
    await main
      .locator(".master-column-picker")
      .getByRole("checkbox", { name: "Motivo", exact: true })
      .uncheck();
    if (info.project.name === "mobile")
      await main
        .getByRole("button", { name: "Cerrar columnas", exact: true })
        .click();
    else await main.locator(".master-grid-tools summary").click();
    await main
      .getByRole("button", { name: /^Nota_QA, fila 2:/ })
      .press("Enter");
    const input = main.getByLabel("Valor de Nota_QA", { exact: true });
    await input.fill("QA diagnóstico conserva buffer");
    await input.blur();
    await checkDiagnosticIdentity(page, {
      rowId: row.id,
      fieldId: field.id,
      rowNumber,
      bufferValue: "QA diagnóstico conserva buffer",
    });
    await main.locator(".master-grid tbody tr").last().scrollIntoViewIfNeeded();
    await expect(
      main.getByRole("button", { name: "Guardar cambios", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await page.screenshot({
      path: info.outputPath(`editor-diagnostico-sticky-${theme}.png`),
      animations: "disabled",
    });
    await main
      .getByRole("button", { name: "Descartar cambios", exact: true })
      .click();
    await page.goto(`/masters/${master.id}/sources/${master.source_id}/view`);
    await expect(
      main.getByRole("button", { name: "Guardar cambios", exact: true }),
    ).toHaveCount(0);
  }
  // Keep one explicit saved criterion to verify account isolation after switching actor.
  await page.goto("/users");
  const panel = page.locator(".saved-searches");
  await panel.locator("summary").click();
  await panel
    .getByLabel("Nombre de búsqueda", { exact: true })
    .fill("QA aislamiento");
  await panel
    .getByRole("button", { name: "Guardar búsqueda", exact: true })
    .click();
  await page.goto("/");
  await page.locator(".home-personalization summary").click();
  await page
    .getByRole("checkbox", { name: "Mostrar Configuración", exact: true })
    .uncheck();
  await expect(
    page.locator(".home-links a[href='/configuration']"),
  ).toHaveCount(0);
  const logout = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/auth/logout" &&
      response.request().method() === "POST",
  );
  await logoutFromMenu(page);
  expect((await logout).status()).toBe(204);
  await expect(
    page.getByRole("button", { name: "Entrar", exact: true }),
  ).toBeVisible();
  await login(page, second);
  await page.goto("/users");
  await expect(page.locator(".saved-searches summary")).toContainText("0/5");
  await page.goto("/");
  await expect(
    page.locator(".home-links a[href='/configuration']"),
  ).toBeVisible();
});
