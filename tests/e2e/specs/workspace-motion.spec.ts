import { test, expect } from "@playwright/test";
import {
  syntheticMe,
  syntheticMaster,
} from "../../../frontend/src/features/masters/testFixtures";

for (const width of [1440, 390]) {
  test(`Workspace motion ${width}: finite effects preserve focus and notification actions`, async ({
    page,
  }) => {
    test.setTimeout(60000);
    const origin = process.env.INC001_BASE_URL!;
    expect(["http://127.0.0.1:15177", "http://localhost:15173"]).toContain(
      origin,
    );
    const unexpected: string[] = [];
    let read = false;
    let patches = 0;
    const item = () => ({
      id: "motion-notice",
      kind: "profile.updated",
      title: "Perfil actualizado",
      message: "Cambios guardados",
      target_url: "/profile",
      created_at: "2026-10-22T15:00:00Z",
      read_at: read ? "2026-10-22T15:01:00Z" : null,
      master_context: null,
    });
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith("/api/")) return route.continue();
      const path = url.pathname.replace("/api/v1", "");
      if (path === "/users/access-request-options")
        return route.fulfill({
          json: { can_review_access_requests: false, areas: [] },
        });
      if (path === "/jobs")
        return route.fulfill({
          json: { count: 0, results: [], next: null, previous: null },
        });
      if (path === "/auth/me") return route.fulfill({ json: syntheticMe });
      if (path === "/auth/activity")
        return route.fulfill({ json: { session: syntheticMe.session } });
      if (path === "/auth/csrf")
        return route.fulfill({ json: { csrf_token: "synthetic-motion-only" } });
      if (path === "/masters")
        return route.fulfill({
          json: {
            results: [syntheticMaster],
            count: 1,
            next: null,
            previous: null,
          },
        });
      if (path === "/masters/home-summary")
        return route.fulfill({
          json: {
            readable_masters_total: 1,
            drafts: { total: 0, items: [] },
            imports: { total: 0, items: [] },
            recent_versions: { total: 0, items: [] },
          },
        });
      if (path === "/notifications/changes")
        return route.fulfill({
          json: { cursor: "synthetic-motion", reset: false, changed: false },
        });
      if (path === "/notifications/events")
        return route.fulfill({
          status: 503,
          json: { code: "service_unavailable" },
        });
      if (path === "/notifications/preferences")
        return route.fulfill({
          json: {
            revision: 0,
            security_in_app: true,
            operational_email: false,
            preferences: {
              profile_updates: true,
              invitations: true,
              master_publications: true,
              grouping: false,
            },
          },
        });
      if (
        path === "/notifications/motion-notice" &&
        route.request().method() === "PATCH"
      ) {
        patches++;
        expect(route.request().postDataJSON()).toEqual({ is_read: true });
        read = true;
        return route.fulfill({
          json: { notification: item(), unread_count: 0 },
        });
      }
      if (path === "/notifications") {
        const results =
          read && url.searchParams.get("read_status") === "unread"
            ? []
            : [item()];
        return route.fulfill({
          json: {
            results,
            count: results.length,
            unread_count: read ? 0 : 1,
            next: null,
            previous: null,
          },
        });
      }
      unexpected.push(`${route.request().method()} ${path}`);
      return route.fulfill({
        status: 503,
        json: { code: "service_unavailable" },
      });
    });
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Inicio", exact: true }),
    ).toBeVisible();
    if (width === 390) {
      const menu = page.locator(".mobile-menu");
      const openMenu = () =>
        test.info().project.use.hasTouch ? menu.tap() : menu.click();
      const sidebar = page.locator(".workspace-sidebar");
      await expect(sidebar).toHaveAttribute("inert", "");
      await openMenu();
      await expect(menu).toHaveAttribute("aria-expanded", "true");
      await expect(sidebar).not.toHaveAttribute("inert", "");
      await expect(
        page.getByRole("navigation", { name: "Principal", exact: true }),
      ).toBeVisible();
      expect(
        await sidebar.evaluate((el) => getComputedStyle(el).transitionProperty),
      ).toContain("transform");
      await expect
        .poll(() => sidebar.evaluate((el) => getComputedStyle(el).transform))
        .toBe("none");
      await page.screenshot({
        path: test.info().outputPath("mobile-drawer.png"),
      });
      const backdrop = page.getByRole("button", {
        name: "Cerrar menú lateral",
        exact: true,
      });
      const outside = { position: { x: width - 12, y: 24 } };
      if (test.info().project.use.hasTouch) await backdrop.tap(outside);
      else await backdrop.click(outside);
      await expect(sidebar).toHaveAttribute("inert", "");
      await expect(menu).toBeFocused();
      await expect(sidebar).toBeHidden();
      await openMenu();
      await page.keyboard.press("Escape");
      await expect(menu).toBeFocused();
      expect(
        await page
          .locator(".home-totals > div")
          .first()
          .evaluate((el) => getComputedStyle(el).animationName),
      ).toBe("workspace-panel-enter");
    }
    const search = page.getByRole("button", {
      name: "Buscar páginas (Ctrl+K)",
      exact: true,
    });
    await search.focus();
    await expect(page.getByRole("tooltip")).toHaveText(
      "Buscar páginas · Ctrl+K",
    );
    await expect(page.getByRole("tooltip")).toBeInViewport({ ratio: 1 });
    expect(
      await search
        .locator("svg")
        .evaluate((el) => getComputedStyle(el).animationName),
    ).toBe("workspace-icon-pop");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    if (width === 1440) {
      await page
        .getByRole("button", { name: "Colapsar barra lateral", exact: true })
        .click();
      const expand = page.getByRole("button", {
        name: "Expandir barra lateral",
        exact: true,
      });
      expect(
        await expand
          .locator("svg")
          .evaluate((el) => getComputedStyle(el).animationName),
      ).toBe("workspace-sidebar-icon");
      await page.getByRole("button", { name: "Maestras", exact: true }).focus();
      await expect(page.getByRole("tooltip")).toHaveText("Maestras");
      await page.keyboard.press("Escape");
      await expand.click();
    }
    for (const dark of [false, true]) {
      const theme = page.getByRole("button", {
        name: dark ? "Activar tema oscuro" : "Activar tema claro",
        exact: true,
      });
      if (await theme.count()) await theme.click();
      expect(
        await page
          .locator(".topbar .theme-button > svg")
          .evaluate((el) => getComputedStyle(el).animationName),
      ).toBe("workspace-theme-turn");
      const help = page.getByRole("button", {
        name: "Ayuda de esta página",
        exact: true,
      });
      // Safari does not focus buttons on pointer activation; exercise keyboard
      // focus restoration with keyboard activation explicitly.
      await help.focus();
      await page.keyboard.press("Enter");
      const modal = page.locator("dialog.modal[open]");
      await expect(modal).toBeVisible();
      expect(
        await modal.evaluate((el) => getComputedStyle(el).animationName),
      ).toBe("workspace-panel-enter");
      await expect(
        page.getByRole("button", {
          name: "Cerrar ayuda de página",
          exact: true,
        }),
      ).toBeFocused();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              document.getAnimations().filter((a) => a.playState === "running")
                .length,
          ),
        )
        .toBe(0);
      // Keep the real parent dialog open to exercise the shared modal stack.
      // Its focus trap intentionally blocks document shortcuts; invoke the
      // existing search trigger directly for this component integration check.
      await search.dispatchEvent("click");
      const nested = page.getByRole("dialog", {
        name: "Ir a una página",
        exact: true,
      });
      await expect(nested).toHaveAttribute("data-modal-layer", "nested");
      expect(
        await nested.evaluate((el) => getComputedStyle(el).animationName),
      ).toBe("workspace-modal-step");
      await expect(nested.locator("input")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(nested).toHaveCount(0);
      await expect(
        page.getByRole("button", {
          name: "Cerrar ayuda de página",
          exact: true,
        }),
      ).toBeFocused();
      await page.screenshot({
        path: test.info().outputPath(`modal-${dark ? "dark" : "light"}.png`),
        fullPage: true,
      });
      await page.keyboard.press("Escape");
      await expect(modal).toHaveCount(0);
      await expect(help).toBeFocused();
    }
    const bell = page.getByRole("button", {
      name: "Notificaciones",
      exact: true,
    });
    await bell.click();
    const panel = page.locator(".notifications-panel");
    await expect(
      panel.getByText("Perfil actualizado", { exact: true }),
    ).toBeVisible();
    expect(
      await bell
        .locator("svg")
        .evaluate((el) => getComputedStyle(el).animationName),
    ).toBe("workspace-bell-ring");
    expect(
      await panel.evaluate((el) => getComputedStyle(el).animationName),
    ).toBe("workspace-panel-enter");
    await panel
      .getByRole("button", { name: "Marcar como leída", exact: true })
      .click();
    await expect.poll(() => patches).toBe(1);
    await expect(
      panel.getByRole("button", { name: "Marcar como leída", exact: true }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(bell).toBeFocused();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page
      .getByRole("button", { name: "Ayuda de esta página", exact: true })
      .click();
    expect(
      await page
        .locator("dialog.modal[open]")
        .evaluate((el) => getComputedStyle(el).animationName),
    ).toBe("none");
    await page.keyboard.press("Escape");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.locator(".user-menu-trigger").click();
    await expect
      .poll(() =>
        page
          .locator(".user-menu-trigger .avatar")
          .evaluate((el) => getComputedStyle(el).transform),
      )
      .not.toBe("none");
    await page.getByText("Preferencias de interfaz", { exact: true }).click();
    await page
      .getByRole("combobox", { name: "Movimiento", exact: true })
      .selectOption("reduced");
    await page.keyboard.press("Escape");
    await bell.click();
    expect(
      await panel.evaluate((el) => getComputedStyle(el).animationName),
    ).toBe("none");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(unexpected).toEqual([]);
  });
}
