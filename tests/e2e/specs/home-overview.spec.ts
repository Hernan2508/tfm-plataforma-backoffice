import { test, expect } from "@playwright/test";
import {
  syntheticMe,
  syntheticMaster,
  syntheticDraft,
  masterId,
  draftId,
} from "../../../frontend/src/features/masters/testFixtures";

for (const width of [1440, 390, 320]) {
  test(`Home overview ${width}: real-summary reuse, illustration, errors and reduced motion`, async ({
    page,
  }) => {
    const origin = process.env.INC001_BASE_URL!;
    expect(["http://127.0.0.1:15177", "http://localhost:15173"]).toContain(
      origin,
    );
    let summaryReads = 0;
    let failed = false;
    let empty = false;
    const unexpected: string[] = [];
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith("/api/")) return route.continue();
      const path = url.pathname.replace("/api/v1", "");
      if (path === "/auth/me") return route.fulfill({ json: syntheticMe });
      if (path === "/auth/csrf")
        return route.fulfill({ json: { csrf_token: "synthetic-home-only" } });
      if (path === "/auth/activity")
        return route.fulfill({ json: { session: syntheticMe.session } });
      if (path === "/masters")
        return route.fulfill({
          json: {
            count: 1,
            results: [syntheticMaster],
            next: null,
            previous: null,
          },
        });
      if (path === "/masters/home-summary") {
        summaryReads++;
        if (failed)
          return route.fulfill({
            status: 503,
            json: { code: "service_unavailable" },
          });
        if (empty)
          return route.fulfill({
            json: {
              readable_masters_total: 2,
              drafts: { total: 0, items: [] },
              imports: { total: 0, items: [] },
              recent_versions: { total: 0, items: [] },
            },
          });
        return route.fulfill({
          json: {
            readable_masters_total: 2,
            drafts: {
              total: 3,
              items: [
                {
                  ...syntheticDraft,
                  master_name: "Matriz Única",
                  target: {
                    kind: "draft",
                    master_id: masterId,
                    draft_id: draftId,
                  },
                },
              ],
            },
            imports: {
              total: 1,
              items: [
                {
                  id: "import-synthetic",
                  master_name: "Backs Agrupados",
                  period: "2026-10",
                  is_stale: false,
                  target: {
                    kind: "import",
                    master_id: masterId,
                    draft_id: draftId,
                    import_id: "import-synthetic",
                  },
                },
              ],
            },
            recent_versions: { total: 0, items: [] },
          },
        });
      }
      if (path === "/users/access-request-options")
        return route.fulfill({
          json: { can_review_access_requests: false, areas: [] },
        });
      if (path === "/notifications/changes")
        return route.fulfill({
          json: { cursor: "home", reset: false, changed: false },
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
    await page.clock.install();
    await page.goto("/");
    const hero = page.getByRole("region", {
      name: "Tu resumen de trabajo",
      exact: true,
    });
    await expect(
      hero.getByText(
        "Tienes 3 borradores abiertos y 1 importación pendiente en tus accesos actuales.",
      ),
    ).toBeVisible();
    expect(summaryReads).toBe(1);
    await expect(
      page.getByRole("button", { name: "Actualizar resumen", exact: true }),
    ).toHaveCount(0);
    await expect(
      hero.getByRole("link", { name: "Continuar mi trabajo" }),
    ).toHaveAttribute(
      "href",
      `/masters/${masterId}/drafts/${draftId}/imports/import-synthetic`,
    );
    await expect(
      hero.getByRole("link", { name: "Consultar maestras" }),
    ).toHaveAttribute("href", "/masters");
    expect(
      await page
        .locator(".home-art-table")
        .evaluate((el) => getComputedStyle(el).animationIterationCount),
    ).toBe("2");
    for (const dark of [false, true]) {
      const theme = page.locator(".topbar .theme-button");
      if ((await theme.getAttribute("aria-pressed")) !== String(dark))
        await theme.click();
      await page.locator(".home-page > .page-heading").scrollIntoViewIfNeeded();
      await page.screenshot({
        path: test.info().outputPath(`home-${dark ? "dark" : "light"}.png`),
        animations: "disabled",
      });
      await page.locator(".home-activity-grid").scrollIntoViewIfNeeded();
      await page.screenshot({
        path: test.info().outputPath(`activity-${dark ? "dark" : "light"}.png`),
        animations: "disabled",
      });
      await page
        .getByRole("region", { name: "Accesos de trabajo", exact: true })
        .scrollIntoViewIfNeeded();
      await page.screenshot({
        path: test
          .info()
          .outputPath(`navigation-${dark ? "dark" : "light"}.png`),
        animations: "disabled",
      });
      expect(
        await hero.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      for (const link of await hero.getByRole("link").all())
        expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(
      await page
        .locator(".home-art-table")
        .evaluate((el) => getComputedStyle(el).animationName),
    ).toBe("none");
    const navigation = page.getByRole("region", {
      name: "Accesos de trabajo",
      exact: true,
    });
    const tabBoxes = await Promise.all(
      (await navigation.getByRole("tab").all()).map((tab) => tab.boundingBox()),
    );
    expect(
      Math.max(...tabBoxes.map((box) => box!.y)) -
        Math.min(...tabBoxes.map((box) => box!.y)),
    ).toBeLessThan(1);
    await navigation.getByRole("tab", { name: "Módulos", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(
      navigation.getByRole("tab", { name: "Favoritos", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(navigation.getByRole("tabpanel")).toBeVisible();
    await navigation
      .getByRole("tab", { name: "Recientes", exact: true })
      .click();
    await expect(
      navigation.getByRole("tab", { name: "Recientes", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await navigation.getByRole("tab", { name: "Módulos", exact: true }).click();
    empty = true;
    await page.clock.fastForward(60000);
    await expect(
      hero.getByText(
        "No hay borradores ni importaciones pendientes en tus accesos actuales.",
      ),
    ).toBeVisible();
    expect(summaryReads).toBe(2);
    await expect(
      page.getByRole("link", { name: "0 operaciones con error", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText("No hay avisos pendientes en tus accesos actuales."),
    ).toBeVisible();
    await page.locator(".home-activity-grid").scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath("empty-dashboard.png"),
      animations: "disabled",
    });
    failed = true;
    await page.clock.fastForward(60000);
    await expect(
      hero.getByText(
        "El resumen no está disponible. Puedes continuar desde tus módulos autorizados.",
      ),
    ).toBeVisible();
    await expect(
      hero.getByRole("link", { name: "Continuar mi trabajo" }),
    ).toHaveCount(0);
    await expect(
      hero.getByRole("link", { name: "Consultar maestras" }),
    ).toBeVisible();
    expect(summaryReads).toBe(3);
    expect(unexpected).toEqual([]);
  });
}
