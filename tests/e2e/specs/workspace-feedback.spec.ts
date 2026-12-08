import { test, expect } from "@playwright/test";
import {
  syntheticMe,
  syntheticMaster,
  syntheticDraft,
  syntheticDraftBatch,
  masterId,
  draftId,
  keyId,
  textId,
  periodId,
} from "../../../frontend/src/features/masters/testFixtures";

for (const width of [1440, 390]) {
  test(`Workspace feedback ${width}: copy, filter and save preserve the editor`, async ({
    page,
  }) => {
    test.setTimeout(60000);
    const origin = process.env.INC001_BASE_URL!;
    expect(["http://127.0.0.1:15177", "http://localhost:15173"]).toContain(
      origin,
    );
    const unexpected: string[] = [];
    let revision = 1;
    let value = "001";
    let batches = 0;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const root = `/masters/${masterId}`;
    const draft = `${root}/drafts/${draftId}`;
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            if (Reflect.get(window, "denyCopy")) throw new Error("denied");
            Reflect.set(window, "copiedText", text);
          },
        },
      });
    });
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith("/api/")) return route.continue();
      const path = url.pathname.replace("/api/v1", "");
      if (path === "/auth/me") return route.fulfill({ json: syntheticMe });
      if (path === "/auth/csrf")
        return route.fulfill({
          json: { csrf_token: "synthetic-feedback-only" },
        });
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
      if (path === root) return route.fulfill({ json: syntheticMaster });
      if (path === draft)
        return route.fulfill({ json: { ...syntheticDraft, revision } });
      if (path === `${root}/sources`)
        return route.fulfill({
          json: { count: 0, results: [], next: null, previous: null },
        });
      if (path === `${draft}/rows/query`)
        return route.fulfill({
          json: {
            context: {
              kind: "draft",
              id: draftId,
              schema_id: syntheticDraft.schema.id,
              revision,
            },
            total_count: 1,
            count: 1,
            page: 1,
            page_size: 50,
            next_page: null,
            previous_page: null,
            results: [
              {
                id: "row-a",
                values: {
                  [keyId]: value,
                  [textId]: "Texto",
                  [periodId]: "202610",
                },
              },
            ],
          },
        });
      if (path === `${draft}/column-values`)
        return route.fulfill({
          json: {
            context: {
              kind: "draft",
              id: draftId,
              schema_id: syntheticDraft.schema.id,
              revision,
            },
            field_id: keyId,
            matched_row_count: 1,
            distinct_count: 1,
            values: [{ key: "a".repeat(64), value, count: 1 }],
            next_cursor: null,
          },
        });
      if (path === `${draft}/rows/batch`) {
        batches++;
        const body = route.request().postDataJSON();
        expect(body.updates).toEqual([
          { id: "row-a", values: { [keyId]: "002" } },
        ]);
        await waiting;
        value = "002";
        revision = 2;
        return route.fulfill({
          json: { ...syntheticDraftBatch, request_id: body.request_id },
        });
      }
      if (path === "/masters/home-summary")
        return route.fulfill({
          json: {
            readable_masters_total: 1,
            drafts: { total: 0, items: [] },
            imports: { total: 0, items: [] },
            recent_versions: { total: 0, items: [] },
          },
        });
      if (path === "/notifications")
        return route.fulfill({
          json: {
            count: 0,
            unread_count: 0,
            results: [],
            next: null,
            previous: null,
          },
        });
      if (path === "/notifications/changes")
        return route.fulfill({
          json: { cursor: "synthetic-feedback", changed: false, reset: false },
        });
      if (path === "/notifications/events")
        return route.fulfill({
          status: 503,
          json: { code: "service_unavailable" },
        });
      unexpected.push(`${route.request().method()} ${path}`);
      return route.fulfill({
        status: 503,
        json: { code: "service_unavailable" },
      });
    });
    await page.setViewportSize({ width, height: 920 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(draft);
    await expect(page.getByRole("grid")).toBeVisible();
    expect(
      await page
        .locator(".master-cell")
        .first()
        .evaluate((el) => getComputedStyle(el).transitionDuration),
    ).toBe("0s");
    if (width === 390)
      await page
        .getByRole("button", { name: "Activar tema oscuro", exact: true })
        .click();
    const filter = page.getByRole("button", {
      name: "Filtrar columna Código",
      exact: true,
    });
    await filter.click();
    const popup = page.getByRole("dialog", { name: /Filtro de Código/ });
    await expect(popup).toBeVisible();
    await popup.getByRole("checkbox").last().uncheck();
    await popup.getByRole("button", { name: "Aplicar", exact: true }).click();
    await expect(filter).toHaveAttribute("data-filter-active", "true");
    await expect(page.locator(".master-filter-dot")).toHaveCount(1);
    await page
      .getByRole("button", { name: "Limpiar filtros", exact: true })
      .click();
    await expect(filter).not.toHaveAttribute("data-filter-active");
    await page
      .getByRole("button", { name: "Código, fila 1: 001", exact: true })
      .dblclick();
    await page
      .getByRole("textbox", { name: "Valor de Código", exact: true })
      .fill("002");
    await page.keyboard.press("Tab");
    await page.locator(".master-sheet-options > summary").click();
    await page
      .getByText("Revisar y copiar cambios pendientes", { exact: true })
      .click();
    const copy = page.getByRole("button", {
      name: "Copiar cambios",
      exact: true,
    });
    await copy.click();
    await expect(
      page.getByText("Cambios copiados. La copia no guarda ni publica datos."),
    ).toBeInViewport({ ratio: 1 });
    expect(
      await page.evaluate(() => Reflect.get(window, "copiedText")),
    ).toContain("002");
    expect(batches).toBe(0);
    await page.evaluate(() => Reflect.set(window, "denyCopy", true));
    await copy.click();
    await expect(
      page.getByText(/No se pudo copiar automáticamente/),
    ).toBeInViewport({ ratio: 1 });
    await expect(
      page.getByRole("textbox", {
        name: "Cambios pendientes para copiar",
        exact: true,
      }),
    ).toHaveValue(/002/);
    await page.screenshot({
      path: test.info().outputPath("copy-feedback.png"),
      fullPage: true,
    });
    await page.keyboard.press("Escape");
    const save = page.getByRole("button", {
      name: "Guardar cambios",
      exact: true,
    });
    const before = await save.boundingBox();
    await save.click();
    await expect(save).toHaveAttribute("aria-busy", "true");
    const during = await save.boundingBox();
    expect(before).toEqual(during);
    release();
    await expect(save).toHaveAttribute("aria-busy", "false");
    await expect(save).toBeDisabled();
    expect(batches).toBe(1);
    await expect(
      page.getByRole("button", { name: "Código, fila 1: 002", exact: true }),
    ).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.getAnimations().filter((a) => a.playState === "running")
              .length,
        ),
      )
      .toBe(0);
    await page.screenshot({
      path: test.info().outputPath("saved-feedback.png"),
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(unexpected).toEqual([]);
  });
}
