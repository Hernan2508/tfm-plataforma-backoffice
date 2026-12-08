import { test, expect } from "@playwright/test";
import { browserQA } from "../isolated-browser-context";
import {
  syntheticMe,
  syntheticMaster,
  syntheticDraft,
} from "../../../frontend/src/features/masters/testFixtures";

for (const width of [1440, 390]) {
  test(`Master periods ${width}: grouping, navigation, permissions and presentation`, async ({
    page,
  }) => {
    test.setTimeout(90000);
    const origin = process.env.INC001_BASE_URL!;
    if (process.env.INC001_BROWSER_QA_CONTEXT) expect(browserQA()).toBeTruthy();
    else
      expect(["http://127.0.0.1:15177", "http://localhost:15173"]).toContain(
        origin,
      );
    const matrices: (typeof syntheticMaster)[] = [
      { ...syntheticMaster, name: "Matriz Única", kind: "matriz_unica" },
      {
        ...syntheticMaster,
        id: "10000000-0000-4000-8000-000000000002",
        name: "Backs Agrupados",
        kind: "backs_agrupados",
      },
    ];
    matrices.push({
      ...syntheticMaster,
      id: "10000000-0000-4000-8000-000000000003",
      name: "Maestra Personal",
      kind: "personal",
      period_granularity: "day",
    });
    let readOnly = false;
    const unexpected: string[] = [];
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith("/api/")) return route.continue();
      const path = url.pathname.replace("/api/v1", "");
      if (path === "/auth/me") return route.fulfill({ json: syntheticMe });
      if (path === "/masters/home-summary")
        return route.fulfill({
          json: {
            readable_masters_total: 3,
            drafts: { total: 0, items: [] },
            imports: { total: 0, items: [] },
            recent_versions: { total: 0, items: [] },
          },
        });
      if (path === "/auth/activity")
        return route.fulfill({ json: { session: syntheticMe.session } });
      if (path === "/auth/csrf")
        return route.fulfill({ json: { csrf_token: "synthetic-legend-only" } });
      if (path === "/users/access-request-options")
        return route.fulfill({
          json: { can_review_access_requests: false, areas: [] },
        });
      if (path === "/masters")
        return route.fulfill({
          json: { count: 3, results: matrices, next: null, previous: null },
        });
      for (const matrix of matrices) {
        if (path === `/masters/${matrix.id}`)
          return route.fulfill({
            json: readOnly
              ? {
                  ...matrix,
                  capabilities: ["masters.read"],
                  available_operations: ["masters.read"],
                }
              : matrix,
          });
        if (path === `/masters/${matrix.id}/periods`)
          return route.fulfill({
            json: {
              results: [
                {
                  year: 2026,
                  periods: [
                    {
                      period:
                        matrix.kind === "personal" ? "2026-10-12" : "2026-10",
                      sources: [],
                      versions: [],
                      drafts: [
                        {
                          ...syntheticDraft,
                          master_id: matrix.id,
                          period:
                            matrix.kind === "personal"
                              ? "2026-10-12"
                              : "2026-10",
                        },
                      ],
                    },
                  ],
                },
                {
                  year: 2025,
                  periods: [
                    {
                      period:
                        matrix.kind === "personal" ? "2025-09-15" : "2025-09",
                      sources: [],
                      versions: [],
                      drafts: [
                        {
                          ...syntheticDraft,
                          id: "20000000-0000-4000-8000-000000000025",
                          master_id: matrix.id,
                          period:
                            matrix.kind === "personal"
                              ? "2025-09-15"
                              : "2025-09",
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          });
      }
      if (path === "/notifications/changes")
        return route.fulfill({
          json: { cursor: "legend", reset: false, changed: false },
        });
      if (path === "/notifications/events")
        return route.fulfill({
          status: 503,
          json: { code: "service_unavailable" },
        });
      if (path === "/notifications" || path === "/jobs")
        return route.fulfill({
          json: {
            count: 0,
            unread_count: 0,
            results: [],
            next: null,
            previous: null,
          },
        });
      unexpected.push(`${route.request().method()} ${path}`);
      return route.fulfill({
        status: 503,
        json: { code: "service_unavailable" },
      });
    });
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    async function navigation() {
      if (width === 390)
        await page
          .getByRole("button", { name: "Abrir menú", exact: true })
          .click();
      return page.getByRole("navigation", { name: "Principal", exact: true });
    }
    for (const matrix of matrices) {
      // Enter directly, without visiting the editor that formerly owned the CSS.
      await page.goto(`/masters/${matrix.id}`);
      await expect(
        page.getByRole("heading", { name: matrix.name, exact: true }),
      ).toBeVisible();
      const nav = await navigation();
      await expect(
        nav.locator(
          ":scope > a .nav-label, .sidebar-section-trigger .nav-label",
        ),
      ).toHaveText([
        "Inicio",
        "Maestras",
        "Cargas de trabajo",
        "ETL",
        "Reportería",
        "Configuración",
      ]);
      await expect(
        nav.getByRole("link", { name: "Usuarios", exact: true }),
      ).toHaveCount(0);
      if (matrix === matrices[0])
        await page.screenshot({
          path: test.info().outputPath(`navigation-${width}.png`),
          animations: "disabled",
        });
      if (width === 390)
        await page
          .getByRole("button", { name: "Cerrar menú", exact: true })
          .click();
      const legend = page.getByRole("table").first();
      await expect(page.locator(".master-version-legends")).toHaveCount(0);
      const latest = page.locator(".master-year-group").filter({
        has: page.locator("summary", { hasText: "2026" }),
      });
      const previous = page.locator(".master-year-group").filter({
        has: page.locator("summary", { hasText: "2025" }),
      });
      async function revealLatest() {
        if ((await latest.getAttribute("open")) === null)
          await latest.locator(":scope > summary").click();
        if (matrix.kind === "personal") {
          const month = latest.locator(".master-month-group");
          if ((await month.getAttribute("open")) === null)
            await month.locator(":scope > summary").click();
        }
      }
      await expect(latest).not.toHaveAttribute("open", "");
      await expect(
        page.locator(".master-year-group[open], .master-month-group[open]"),
      ).toHaveCount(0);
      await expect(page.getByRole("table")).toHaveCount(0);
      await latest.locator(":scope > summary").click();
      await expect(latest.locator(".master-month-group")).toHaveCount(
        matrix.kind === "personal" ? 1 : 0,
      );
      if (matrix.kind === "personal") {
        await expect(latest.locator(".master-month-group")).not.toHaveAttribute(
          "open",
          "",
        );
        await latest.locator(".master-month-group > summary").click();
      }
      await expect(previous).not.toHaveAttribute("open", "");
      const resize = legend.getByRole("separator", {
        name: "Ancho de Nombre",
        exact: true,
      });
      const originalWidth = Number(await resize.getAttribute("aria-valuenow"));
      await resize.focus();
      await page.keyboard.press("ArrowRight");
      await expect(resize).toHaveAttribute(
        "aria-valuenow",
        String(originalWidth + 16),
      );
      await page.reload();
      await expect(latest).not.toHaveAttribute("open", "");
      await latest.locator(":scope > summary").click();
      await expect(latest.locator(".master-month-group")).toHaveCount(
        matrix.kind === "personal" ? 1 : 0,
      );
      if (matrix.kind === "personal") {
        await expect(latest.locator(".master-month-group")).not.toHaveAttribute(
          "open",
          "",
        );
        await latest.locator(".master-month-group > summary").click();
      }
      await expect(resize).toHaveAttribute(
        "aria-valuenow",
        String(originalWidth + 16),
      );
      await page
        .getByRole("button", { name: "Restablecer anchos", exact: true })
        .click();
      await expect(resize).toHaveAttribute(
        "aria-valuenow",
        String(originalWidth),
      );
      for (const dark of [false, true]) {
        const theme = page.locator(".topbar .theme-button");
        if ((await theme.getAttribute("aria-pressed")) !== String(dark))
          await theme.click();
        for (const group of [latest, previous]) {
          const summary = group.locator(":scope > summary");
          if ((await group.getAttribute("open")) !== null) {
            await summary.focus();
            await page.keyboard.press("Enter");
            await expect(group).not.toHaveAttribute("open", "");
            await expect(group.getByRole("table")).toBeHidden();
          }
          await summary.focus();
          await page.keyboard.press("Space");
          await expect(group).toHaveAttribute("open", "");
          const month = group.locator(".master-month-group");
          if (
            matrix.kind === "personal" &&
            (await month.getAttribute("open")) === null
          )
            await month.locator("summary").click();
          await group.evaluate((el) =>
            Promise.all(
              el
                .getAnimations({ subtree: true })
                .map((animation) => animation.finished),
            ),
          );
          const geometry = await group.evaluate((el) => {
            const summary = el
              .querySelector("summary")!
              .getBoundingClientRect();
            const table = el.querySelector("table")!.getBoundingClientRect();
            return {
              gap: table.top - summary.bottom,
              summaryHeight: summary.height,
              headers: Array.from(el.querySelectorAll("th"), (header) => {
                const style = getComputedStyle(header);
                return {
                  left: style.paddingLeft,
                  right: style.paddingRight,
                  align: style.textAlign,
                };
              }),
            };
          });
          expect(geometry.gap).toBeGreaterThanOrEqual(12);
          expect(geometry.summaryHeight).toBeGreaterThanOrEqual(80);
          expect(geometry.headers).toHaveLength(7);
          for (const header of geometry.headers) {
            expect(header.left).toBe(header.right);
            expect(header.align).toBe("center");
          }
          await test
            .info()
            .attach(
              `${matrix.kind}-${dark ? "dark" : "light"}-${await summary.getAttribute("aria-label")}-geometry`,
              {
                body: JSON.stringify(geometry),
                contentType: "application/json",
              },
            );
        }
        await latest.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: test
            .info()
            .outputPath(
              `${matrix.kind}-${dark ? "dark" : "light"}-year-tables.png`,
            ),
          animations: "disabled",
        });
        await previous.locator(":scope > summary").focus();
        await page.keyboard.press("Enter");
        await expect(previous).not.toHaveAttribute("open", "");
        for (const kind of ["acciones", "estados"]) {
          const help = legend.getByRole("columnheader").getByRole("button", {
            name: `Ayuda de ${kind}`,
            exact: true,
          });
          await help.scrollIntoViewIfNeeded();
          if (test.info().project.use.hasTouch) await help.tap();
          else await help.click();
          const popup = page.getByRole("dialog", {
            name: `Ayuda de ${kind}`,
            exact: true,
          });
          await expect(popup).toBeVisible();
          await expect(popup).toBeInViewport({ ratio: 1 });
          expect(
            await popup.evaluate((el) => getComputedStyle(el).position),
          ).toBe("fixed");
          expect(
            await popup.evaluate((el) => getComputedStyle(el).animationName),
          ).toBe("master-legend-arrive");
          await popup.evaluate((el) =>
            Promise.all(
              el.getAnimations().map((animation) => animation.finished),
            ),
          );
          await page.screenshot({
            path: test
              .info()
              .outputPath(
                `${matrix.kind}-${dark ? "dark" : "light"}-${kind}.png`,
              ),
          });
          await popup
            .getByRole("button", { name: "Cerrar ayuda", exact: true })
            .click();
          await expect(popup).toHaveCount(0);
          await expect(help).toBeFocused();
          await page.keyboard.press("Enter");
          await expect(popup).toBeVisible();
          await page.keyboard.press("Escape");
          await expect(popup).toHaveCount(0);
        }
        for (const mode of ["Crear manualmente", "Importar CSV"]) {
          await page.getByRole("button", { name: mode, exact: true }).click();
          const modal = page.getByRole("dialog", { name: mode, exact: true });
          await expect(modal).toBeInViewport({ ratio: 1 });
          await modal.evaluate((element) =>
            Promise.all(
              element
                .getAnimations({ subtree: true })
                .map((animation) => animation.finished),
            ),
          );
          const rect = (await modal.boundingBox())!;
          if (mode === "Importar CSV") {
            const margin = width === 1440 ? 24 : 8;
            expect(rect.height).toBeLessThanOrEqual(900 - 2 * margin + 1);
            expect(rect.y).toBeGreaterThanOrEqual(margin - 1);
            expect(rect.y + rect.height).toBeLessThanOrEqual(900 - margin + 1);
          } else expect(rect.height).toBeLessThan(480);
          await expect(
            modal.getByRole("button", { name: "Cancelar", exact: true }),
          ).toBeInViewport({ ratio: 1 });
          await page.screenshot({
            path: test
              .info()
              .outputPath(
                `${matrix.kind}-${dark ? "dark" : "light"}-${mode}.png`,
              ),
            animations: "disabled",
          });
          await modal
            .getByRole("button", { name: "Cancelar", exact: true })
            .click();
          await expect(modal).toHaveCount(0);
        }
      }
      await page.emulateMedia({ reducedMotion: "reduce" });
      await revealLatest();
      expect(
        await latest
          .locator(".master-versions-scroll")
          .evaluate((el) => getComputedStyle(el).animationName),
      ).toBe("none");
      await legend
        .getByRole("button", { name: "Ayuda de estados", exact: true })
        .click();
      const reduced = page.getByRole("dialog", {
        name: "Ayuda de estados",
        exact: true,
      });
      expect(
        await reduced.evaluate((el) => getComputedStyle(el).animationName),
      ).toBe("none");
      await page.keyboard.press("Escape");
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await revealLatest();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await expect(
        legend
          .getByRole("columnheader")
          .getByRole("button", { name: "Ayuda de estados", exact: true }),
      ).toBeVisible();
      if (width === 390) {
        await page.setViewportSize({ width: 320, height: 900 });
        const compact = await latest
          .locator(":scope > summary")
          .evaluate((el) => {
            const box = el.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(el.querySelector(".master-year-label")!);
            return {
              left: box.left,
              right: box.right,
              scroll: el.scrollWidth,
              width: el.clientWidth,
              yearLines: new Set(
                Array.from(range.getClientRects(), (rect) => rect.top),
              ).size,
            };
          });
        expect(compact.left).toBeGreaterThanOrEqual(0);
        expect(compact.right).toBeLessThanOrEqual(320);
        expect(compact.scroll).toBeLessThanOrEqual(compact.width);
        expect(compact.yearLines).toBe(1);
        await latest.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: test.info().outputPath(`${matrix.kind}-320-year.png`),
          animations: "disabled",
        });
        await page.setViewportSize({ width, height: 900 });
      }
    }
    // Client-side navigation must not preserve expanded years or months from another master.
    for (const matrix of [matrices[0], matrices[2], matrices[0]]) {
      const nav = await navigation();
      await nav.getByRole("link", { name: matrix.name, exact: true }).click();
      await expect(
        page.getByRole("heading", { name: matrix.name, exact: true }),
      ).toBeVisible();
      await expect(
        page.locator(".master-year-group[open], .master-month-group[open]"),
      ).toHaveCount(0);
      await page.locator(".master-year-group > summary").first().click();
      if (matrix.kind === "personal")
        await page.locator(".master-month-group > summary").first().click();
    }
    readOnly = true;
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Matriz Única", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Crear manualmente", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Importar CSV", exact: true }),
    ).toHaveCount(0);
    await expect(page.locator(".master-year-group[open]")).toHaveCount(0);
    expect(unexpected).toEqual([]);
  });
}
