import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fillSecret, textContrastSample } from "../sensitive";

test("Usuarios centrado visual solo consulta", async ({ page }, info) => {
  test.setTimeout(60_000);
  const fixture = JSON.parse(
    readFileSync(process.env.INC001_FIXTURES!, "utf8"),
  );
  const actor = fixture.team_profiles.admin;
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
  const sourceProfiles = [
    fixture.profiles.master_owner,
    fixture.profiles.reader,
    fixture.team_profiles.operator,
  ];
  const sourceUsers = [];
  for (const profile of sourceProfiles) {
    const response = await page.request.get(`/api/v1/users/${profile.id}`);
    expect(response.status()).toBe(200);
    sourceUsers.push(await response.json());
  }
  const areas = [
    { ...fixture.areas[0], code: "COM", name: "COM" },
    { ...fixture.areas[1], code: "STC", name: "STC" },
  ];
  const users = sourceUsers.map((user, index) => ({
    ...user,
    photo_url: null,
    display_name:
      index === 2
        ? "Persona QA con nombre y apellidos extensos para revisar la lectura completa"
        : index === 0
          ? "Persona QA una membresía"
          : "Persona QA dos membresías",
    email:
      index === 2
        ? "persona.qa.correo.extenso.para.revision.visual@subdominio.sintetico.acceptance.test"
        : `qa-visual-${index}@acceptance.test`,
    area_memberships:
      index === 1
        ? [
            { area: areas[0], role: "administrator" },
            { area: areas[1], role: null },
          ]
        : [{ area: areas[0], role: index === 2 ? null : "supervisor" }],
  }));
  await page.route(/\/api\/v1\/users(?:\?|$)/, async (route) => {
    if (route.request().method() !== "GET")
      throw new Error("Mutación inesperada bloqueada por QA visual");
    await route.fulfill({
      json: { count: users.length, next: null, previous: null, results: users },
    });
  });
  let writes = 0;
  page.on("request", (req) => {
    if (
      new URL(req.url()).pathname.startsWith("/api/v1/users") &&
      req.method() !== "GET"
    )
      writes++;
  });
  if (process.env.INC001_USERS_VISUAL_PHASE === "toolbar-final") {
    await page.goto("/users");
    const table = page.getByRole("table", {
      name: "Usuarios autorizados",
      exact: true,
    });
    await expect(table.locator("tbody tr")).toHaveCount(3);
    await expect(
      table.locator('[data-count-state="assigned"]').first(),
    ).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const observations: Array<{
      width: number;
      mode: string;
      controls: Array<{ y: number; height: number }>;
      hoverContrast: number;
      keyboardFocused: boolean;
      optionCount: number;
      openAttribute: boolean;
      optionsContained: boolean;
      pageContained: boolean;
    }> = [];
    const heights: Record<string, number> = {};
    for (const [width, mode] of [
      [1440, "light"],
      [320, "dark"],
    ] as const) {
      await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
      if ((await page.locator("html").getAttribute("data-theme")) !== mode)
        await page
          .getByRole("button", { name: /^Activar tema (claro|oscuro)$/ })
          .click();
      const tools = page.locator(".accounts-table-tools");
      const density = page.getByRole("combobox", {
        name: "Densidad de filas",
        exact: true,
      });
      const picker = tools.locator("details.presentation-column-picker"),
        summary = picker.locator("summary");
      await tools.scrollIntoViewIfNeeded();
      const controls = await tools.evaluate((el) =>
        [
          el.querySelector("select")!,
          el.querySelector("details.presentation-column-picker")!,
        ].map((control) => {
          const box = control.getBoundingClientRect();
          return { y: box.y, height: box.height };
        }),
      );
      await summary.hover();
      const hoverContrast = await textContrastSample(summary);
      await page.screenshot({
        path: info.outputPath(`barra-final-${width}-${mode}-cerrada.png`),
        animations: "disabled",
      });
      await summary.focus();
      await summary.press("Enter");
      await picker.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath(`barra-final-${width}-${mode}-abierta.png`),
        animations: "disabled",
      });
      await picker.screenshot({
        path: info.outputPath(`barra-final-${width}-${mode}-opciones.png`),
        animations: "disabled",
      });
      observations.push({
        width,
        mode,
        controls,
        hoverContrast,
        keyboardFocused: await summary.evaluate(
          (el) => document.activeElement === el,
        ),
        optionCount: await picker.getByRole("checkbox").count(),
        openAttribute: (await picker.getAttribute("open")) !== null,
        optionsContained: await picker.evaluate(
          (el) =>
            el.scrollHeight <= el.clientHeight &&
            el.scrollWidth <= el.clientWidth,
        ),
        pageContained: await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      });
      await summary.press("Enter");
      if (width === 1440) {
        for (const [value, label] of [
          ["comfortable", "comoda"],
          ["compact", "compacta"],
        ] as const) {
          await density.selectOption(value);
          await expect(
            table.locator('[data-count-state="assigned"]').first(),
          ).toBeVisible();
          heights[value] = await table
            .locator("tbody tr")
            .first()
            .evaluate((el) => el.getBoundingClientRect().height);
          await tools.scrollIntoViewIfNeeded();
          await page.screenshot({
            path: info.outputPath(`barra-final-1440-light-${label}.png`),
            animations: "disabled",
          });
        }
        await density.selectOption("comfortable");
      }
    }
    await info.attach("metricas-barra-y-misma-fila-catalogo-listo", {
      body: JSON.stringify({ observations, heights }),
      contentType: "application/json",
    });
    for (const item of observations) {
      expect
        .soft(Math.abs(item.controls[0].height - 44))
        .toBeLessThanOrEqual(1);
      expect
        .soft(Math.abs(item.controls[1].height - 44))
        .toBeLessThanOrEqual(1);
      if (item.width === 1440)
        expect
          .soft(Math.abs(item.controls[0].y - item.controls[1].y))
          .toBeLessThanOrEqual(1);
      expect.soft(item.hoverContrast).toBeGreaterThanOrEqual(4.5);
      expect.soft(item.openAttribute).toBe(true);
      expect.soft(item.keyboardFocused).toBe(true);
      expect.soft(item.optionCount).toBe(6);
      expect.soft(item.optionsContained).toBe(true);
      expect.soft(item.pageContained).toBe(true);
    }
    expect
      .soft(heights.comfortable - heights.compact)
      .toBeGreaterThanOrEqual(4);
    expect(writes).toBe(0);
    return;
  }
  let savedIdentityWidth: string | null = null;
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
    for (const mode of [width === 1440 ? "light" : "dark"]) {
      const toggle = page.getByRole("button", {
        name: /^Activar tema (claro|oscuro)$/,
      });
      await expect(toggle).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== mode)
        await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
      await page.goto("/users");
      const table = page.getByRole("table", {
        name: "Usuarios autorizados",
        exact: true,
      });
      await expect(table.locator("tbody tr").first()).toBeVisible();
      await expect(table.locator("tbody tr")).toHaveCount(3);
      await expect(
        table.locator('[data-count-state="assigned"]').first(),
      ).toBeVisible();
      await expect(table.locator("thead th:not([hidden])")).toHaveCount(6);
      await expect(
        table.getByRole("columnheader", { name: /^Área y rol/ }),
      ).toBeVisible();
      if (
        width === 1440 &&
        !["pending-actions", "density-flows-pending"].includes(
          process.env.INC001_USERS_VISUAL_PHASE ?? "",
        )
      ) {
        const density = page.getByRole("combobox", {
          name: "Densidad de filas",
          exact: true,
        });
        await expect(density).toHaveValue("comfortable");
        await expect(
          table.locator('[data-count-state="assigned"]').first(),
        ).toBeVisible();
        let comfortable: number[] | undefined;
        if (process.env.INC001_USERS_VISUAL_PHASE !== "density-pending") {
          await page.locator(".accounts-table-tools").scrollIntoViewIfNeeded();
          await page.screenshot({
            path: info.outputPath("usuarios-1440-light-densidad-comoda.png"),
            animations: "disabled",
          });
          comfortable = await table
            .locator("tbody tr")
            .evaluateAll((rows) =>
              rows.map((row) => row.getBoundingClientRect().height),
            );
        }
        await density.selectOption("compact");
        const compact = await table
          .locator("tbody tr")
          .evaluateAll((rows) =>
            rows.map((row) => row.getBoundingClientRect().height),
          );
        if (comfortable) {
          expect(
            compact.some((height, index) => comfortable![index] - height >= 4),
          ).toBe(true);
          for (const text of await table
            .locator(
              ".account-table-identity strong, .account-table-identity span",
            )
            .all())
            expect(
              await text.evaluate((el) => el.scrollHeight <= el.clientHeight),
            ).toBe(true);
          await page.screenshot({
            path: info.outputPath("usuarios-1440-light-densidad-compacta.png"),
            animations: "disabled",
          });
        }
        await page.reload();
        await expect(table.locator("tbody tr")).toHaveCount(3);
        await expect(
          table.locator('[data-count-state="assigned"]').first(),
        ).toBeVisible();
        await expect(density).toHaveValue("compact");
        await expect(
          table.locator('[data-count-state="assigned"]').first(),
        ).toBeVisible();
        const persisted = await table
          .locator("tbody tr")
          .evaluateAll((rows) =>
            rows.map((row) => row.getBoundingClientRect().height),
          );
        expect(
          persisted.every(
            (height, index) => Math.abs(height - compact[index]) <= 1,
          ),
        ).toBe(true);
        await density.selectOption("comfortable");
      }
      if (savedIdentityWidth)
        await expect(
          table.getByRole("separator", {
            name: "Ancho de Identidad",
            exact: true,
          }),
        ).toHaveAttribute("aria-valuenow", savedIdentityWidth);
      await page.locator(".accounts-table-tools").scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath(`usuarios-${width}-${mode}-barra-contexto.png`),
        animations: "disabled",
      });
      const scroll = page.locator(".accounts-table-scroll");
      if (!(
        process.env.INC001_USERS_VISUAL_PHASE === "pending-actions" &&
        width === 1440
      )) {
        const alignment = await table
          .locator("thead tr, tbody tr")
          .evaluateAll((rows) =>
            rows.map((row) =>
              Array.from(row.children)
                .filter((cell) => !cell.hasAttribute("hidden"))
                .map((cell) => getComputedStyle(cell).textAlign),
            ),
          );
        expect(
          alignment.every(
            (row) =>
              row[0] === "left" &&
              row[1] === "left" &&
              row.slice(2).every((value) => value === "center"),
          ),
        ).toBe(true);
        const multi = table.locator("tbody tr").nth(1);
        await expect(
          multi.locator('td[data-label="Área y rol"]'),
        ).toContainText("COM");
        await expect(
          multi.locator('td[data-label="Área y rol"]'),
        ).toContainText("STC");
        await expect(
          multi.locator('td[data-label="Área y rol"]'),
        ).toContainText("Administrador");
        await expect(
          multi.locator('td[data-label="Área y rol"]'),
        ).toContainText("Sin rol asignado");
        await expect(
          table
            .locator("tbody tr")
            .nth(2)
            .locator('td[data-label="Área y rol"]'),
        ).toContainText("Sin rol asignado");
        for (const text of await table
          .locator(
            ".account-table-identity strong, .account-table-identity span",
          )
          .all())
          expect(
            await text.evaluate((el) => el.scrollWidth <= el.clientWidth),
          ).toBe(true);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        await scroll.evaluate((element) => {
          element.scrollLeft = 0;
        });
        await scroll.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: info.outputPath(`usuarios-${width}-${mode}-identidad.png`),
          animations: "disabled",
        });
        for (const column of ["Área y rol", "Responsable de"]) {
          const cell = table.locator(
            `tbody tr:first-child td[data-label="${column}"]`,
          );
          await scroll.evaluate(
            (element, left) => {
              element.scrollLeft = left;
            },
            await cell.evaluate((el) => (el as HTMLElement).offsetLeft),
          );
          if (column === "Responsable de") {
            await expect(
              table.locator('[data-count-state="assigned"]').first(),
            ).toBeVisible();
            await expect(
              table.locator(".account-responsibility-empty").first(),
            ).toContainText("Sin asignaciones");
            await expect(
              table.locator('button[data-count-state="empty"]'),
            ).toHaveCount(0);
          }
          await page.screenshot({
            path: info.outputPath(
              `usuarios-${width}-${mode}-${column === "Área y rol" ? "area-rol" : "responsabilidades"}.png`,
            ),
            animations: "disabled",
          });
        }
        const responsible = table
          .locator('[data-count-state="assigned"]')
          .first();
        await responsible.click();
        const responsibilitiesModal = page.getByRole("dialog", {
          name: /^Maestras a cargo de /,
        });
        await expect(responsibilitiesModal).toContainText(
          "Solo se muestran las asignaciones del catálogo consultable",
        );
        await responsibilitiesModal.screenshot({
          path: info.outputPath(
            `usuarios-${width}-${mode}-modal-responsabilidades.png`,
          ),
          animations: "disabled",
        });
        await responsibilitiesModal
          .getByRole("button", { name: "Cerrar", exact: true })
          .click();
      }
      await scroll.evaluate((element) => {
        element.scrollLeft = element.scrollWidth;
      });
      expect(
        await table
          .locator(".account-row-actions")
          .first()
          .evaluate((element) => getComputedStyle(element).justifyContent),
      ).toBe("center");
      const firstAction = table.locator(".account-row-actions button").first();
      await firstAction.focus();
      await firstAction.press("Tab");
      await page.keyboard.press("Shift+Tab");
      await expect(firstAction).toBeFocused();
      expect(
        await firstAction.evaluate((el) => {
          const css = getComputedStyle(el);
          return (
            (css.outlineStyle !== "none" && parseFloat(css.outlineWidth) > 0) ||
            css.boxShadow !== "none"
          );
        }),
      ).toBe(true);
      for (const icon of await table
        .locator(".account-row-actions button svg")
        .all())
        expect(await icon.evaluate((el) => getComputedStyle(el).color)).toBe(
          "rgb(255, 255, 255)",
        );
      await firstAction.hover();
      expect(await textContrastSample(firstAction)).toBeGreaterThanOrEqual(4.5);
      await page.screenshot({
        path: info.outputPath(`usuarios-${width}-${mode}-acciones.png`),
        animations: "disabled",
      });
      if (width === 1440) {
        const handle = table.getByRole("separator", {
          name: "Ancho de Identidad",
          exact: true,
        });
        await scroll.evaluate((element) => {
          element.scrollLeft = 0;
        });
        await handle.press("ArrowRight");
        savedIdentityWidth = await handle.getAttribute("aria-valuenow");
        await page.screenshot({
          path: info.outputPath("usuarios-1440-light-ancho-ajustado.png"),
          animations: "disabled",
        });
      }
    }
  }
  expect(writes).toBe(0);
});
