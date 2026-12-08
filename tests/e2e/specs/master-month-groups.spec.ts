import { test, expect } from "@playwright/test";
import {
  syntheticMe,
  syntheticMaster,
  syntheticSource,
} from "../../../frontend/src/features/masters/testFixtures";

for (const width of [1440, 390]) {
  test(`Años y meses ${width}: tres maestras, fechas, nombres y reentrada`, async ({
    page,
  }, info) => {
    test.setTimeout(90000);
    const origin = process.env.INC001_BASE_URL!;
    expect(origin).toBe("http://127.0.0.1:15177");
    const masters = [
      {
        ...syntheticMaster,
        name: "Matriz Única",
        kind: "matriz_unica",
        period_granularity: "month",
      },
      {
        ...syntheticMaster,
        id: "10000000-0000-4000-8000-000000000002",
        name: "Backs Agrupados",
        kind: "backs_agrupados",
        period_granularity: "month",
      },
      {
        ...syntheticMaster,
        id: "10000000-0000-4000-8000-000000000003",
        name: "Maestra Personal",
        kind: "personal",
        period_granularity: "day",
      },
    ];
    const unexpected: string[] = [];
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith("/api/")) return route.continue();
      const path = url.pathname.replace("/api/v1", "");
      if (path === "/auth/me") return route.fulfill({ json: syntheticMe });
      if (path === "/auth/activity")
        return route.fulfill({ json: { session: syntheticMe.session } });
      if (path === "/auth/csrf")
        return route.fulfill({ json: { csrf_token: "synthetic-months" } });
      if (path === "/users/access-request-options")
        return route.fulfill({
          json: { can_review_access_requests: false, areas: [] },
        });
      if (path === "/masters")
        return route.fulfill({
          json: { count: 3, results: masters, next: null, previous: null },
        });
      if (path === "/masters/home-summary")
        return route.fulfill({
          json: {
            readable_masters_total: 3,
            drafts: { total: 0, items: [] },
            imports: { total: 0, items: [] },
            recent_versions: { total: 0, items: [] },
          },
        });
      for (const master of masters) {
        if (path === `/masters/${master.id}`)
          return route.fulfill({ json: master });
        if (path === `/masters/${master.id}/periods`) {
          const daily = master.kind === "personal";
          const periods = daily
            ? ["2026-10-01", "2026-10-31", "2026-11-01", "2026-11-30"]
            : ["2026-10", "2026-11"];
          return route.fulfill({
            json: {
              results: [
                {
                  year: 2026,
                  periods: periods.map((period, index) => ({
                    period,
                    drafts: [],
                    versions: [],
                    sources: [
                      {
                        ...syntheticSource,
                        id: `${master.id.slice(0, -1)}${index + 4}`,
                        master_id: master.id,
                        period,
                        name: daily
                          ? `Maestra_Personal_${period.replaceAll("-", "")}_replica.csv`
                          : `${master.kind}_${period}.csv`,
                      },
                    ],
                  })),
                },
              ],
            },
          });
        }
      }
      if (path === "/notifications/changes")
        return route.fulfill({
          json: { cursor: "months", reset: false, changed: false },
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
    for (const master of masters) {
      await page.goto(`/masters/${master.id}`);
      await expect(
        page.getByRole("heading", { name: master.name, exact: true }),
      ).toBeVisible();
      const year = page.locator(".master-year-group");
      const months = page.locator(".master-month-group");
      await expect(year).not.toHaveAttribute("open", "");
      await expect(page.getByRole("table")).toHaveCount(0);
      await year.locator(":scope > summary").focus();
      await page.keyboard.press("Enter");
      await expect(months).toHaveCount(2);
      await expect(months.first()).not.toHaveAttribute("open", "");
      await expect(months.last()).not.toHaveAttribute("open", "");
      await expect(months.first().locator("summary")).toContainText(
        "Noviembre 2026",
      );
      await expect(page.getByRole("table")).toHaveCount(0);
      await months.first().locator("summary").click();
      const table = page.getByRole("table", {
        name: "Archivos de Noviembre 2026",
      });
      await expect(table).toBeVisible();
      if (master.kind === "personal") {
        await expect(
          table.getByRole("cell", { name: "30/11/2026", exact: true }),
        ).toBeVisible();
        await expect(
          table.getByRole("cell", { name: "01/11/2026", exact: true }),
        ).toBeVisible();
        await expect(table).not.toContainText("replica");
        await expect(table).toContainText("Maestra_Personal_20261130.csv");
      }
      for (const dark of [false, true]) {
        const theme = page.locator(".topbar .theme-button");
        if ((await theme.getAttribute("aria-pressed")) !== String(dark))
          await theme.click();
        await year.scrollIntoViewIfNeeded();
        await table.locator("..").evaluate((el) => {
          el.scrollLeft = 0;
        });
        await page.mouse.move(0, 0);
        if (width < 600) {
          expect(
            await year
              .locator(":scope > summary .master-year-hide")
              .evaluate((el) => getComputedStyle(el).display),
          ).toBe("none");
          const summary = months.first().locator(":scope > summary");
          const arrow = await summary
            .locator(".master-year-chevron")
            .boundingBox();
          const box = await summary.boundingBox();
          expect(arrow!.y + arrow!.height).toBeLessThanOrEqual(
            box!.y + box!.height,
          );
          expect(arrow!.x + arrow!.width).toBeLessThanOrEqual(
            box!.x + box!.width,
          );
        }
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        await page.screenshot({
          path: info.outputPath(
            `${master.kind}-${width}-${dark ? "dark" : "light"}.png`,
          ),
          animations: "disabled",
        });
        const help = table.getByRole("button", {
          name: "Ayuda de estados",
          exact: true,
        });
        await help.click();
        await expect(
          page.getByRole("dialog", { name: "Ayuda de estados" }),
        ).toBeInViewport({ ratio: 1 });
        await page.keyboard.press("Escape");
        await expect(help).toBeFocused();
      }
      await page.reload();
      await expect(
        page.getByRole("heading", { name: master.name, exact: true }),
      ).toBeVisible();
      await expect(year).not.toHaveAttribute("open", "");
      await expect(months.first()).not.toHaveAttribute("open", "");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await year.locator(":scope > summary").click();
      await months.first().locator("summary").click();
      expect(
        await months
          .first()
          .locator(".master-versions-scroll")
          .evaluate((el) => getComputedStyle(el).animationName),
      ).toBe("none");
      await page.emulateMedia({ reducedMotion: "no-preference" });
    }
    expect(unexpected).toEqual([]);
  });
}
