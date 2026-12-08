import { test, expect } from "@playwright/test";
import { syntheticMe } from "../../../frontend/src/features/masters/testFixtures";

for (const width of [1440, 390]) {
  test(`Pretemporal ${width}: carga, errores, consulta, temas y foco`, async ({
    page,
  }, info) => {
    test.setTimeout(90000);
    const origin = process.env.INC001_BASE_URL!;
    expect(origin).toBe("http://127.0.0.1:15177");
    const load = {
      id: "10000000-0000-4000-8000-000000000001",
      filename: "PSI_synthetic_20261105.zip",
      created_at: "2026-11-05T08:00:00Z",
      files: 16,
      counts: { recepcionados: 8416, pendientes: 1120, otros: 0 },
      headers: [
        "Ticket",
        "estado",
        "FechaRegistro",
        "Quiebre",
        "motivo",
        "submotivo",
        "requerimiento",
      ],
    };
    let attempt = 0;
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
        return route.fulfill({ json: { csrf_token: "synthetic-pretemporal" } });
      if (path === "/users/access-request-options")
        return route.fulfill({
          json: { can_review_access_requests: false, areas: [] },
        });
      if (path === "/masters" || path === "/jobs" || path === "/notifications")
        return route.fulfill({
          json: {
            count: 0,
            unread_count: 0,
            results: [],
            next: null,
            previous: null,
          },
        });
      if (path === "/masters/home-summary")
        return route.fulfill({
          json: {
            readable_masters_total: 0,
            drafts: { total: 0, items: [] },
            imports: { total: 0, items: [] },
            recent_versions: { total: 0, items: [] },
          },
        });
      if (path === "/notifications/changes")
        return route.fulfill({
          json: { cursor: "synthetic", reset: false, changed: false },
        });
      if (path === "/notifications/events")
        return route.fulfill({
          status: 503,
          json: { code: "service_unavailable" },
        });
      if (path === "/workloads/pretemporal") {
        if (route.request().method() === "POST") {
          attempt++;
          return route.fulfill({
            json:
              attempt === 1
                ? {
                    batch: null,
                    records: 100,
                    reused: false,
                    errors: [
                      {
                        code: "ticket_required",
                        message: "Ticket es obligatorio.",
                        count: 100,
                        examples: [{ file: "synthetic.csv", row: 2 }],
                      },
                    ],
                  }
                : { batch: load, records: 9536, reused: false, errors: [] },
          });
        }
        return route.fulfill({ json: { count: 1, results: [load] } });
      }
      if (path === `/workloads/pretemporal/${load.id}/rows`)
        return route.fulfill({
          json: {
            batch: load,
            count: 1,
            results: [
              {
                position: 1,
                ticket: "SYN-001",
                category: url.searchParams.get("category"),
                source_file: "synthetic.csv",
                source_row: 2,
                values: [
                  "SYN-001",
                  url.searchParams.get("category") === "pendientes"
                    ? "PENDIENTE"
                    : "Recepcionado",
                  "05/11/2026",
                  "Sintético",
                  "Consulta",
                  "General",
                  "",
                ],
              },
            ],
          },
        });
      if (
        route.request().method() === "GET" &&
        path === `/workloads/pretemporal/${load.id}/classification`
      )
        return route.fulfill({
          json: {
            load_id: load.id,
            source: null,
            reason:
              "No hay una fuente vigente de Backs Agrupados disponible con tus permisos.",
            counts: { com: 0, non_com: 0, unmatched: 0, ambiguous: 0 },
            received_counts: { com: 0, non_com: 0, unmatched: 0, ambiguous: 0 },
            eligible_count: 0,
            can_generate: false,
          },
        });
      unexpected.push(path);
      return route.fulfill({
        status: 503,
        json: { code: "service_unavailable" },
      });
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/workloads/pretemporal");
    await expect(
      page.getByRole("heading", { name: "Pretemporal", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: /PSI_synthetic/ }).click();
    await expect(page.getByRole("cell", { name: "SYN-001" })).toBeVisible();
    for (const dark of [false, true]) {
      const theme = page.locator(".topbar .theme-button");
      if ((await theme.getAttribute("aria-pressed")) !== String(dark))
        await theme.click();
      await page.screenshot({
        path: info.outputPath(
          `pretemporal-${width}-${dark ? "dark" : "light"}.png`,
        ),
        fullPage: true,
      });
    }
    await page.getByRole("button", { name: "Subir ZIP", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Cargar Pretemporal" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel(/Archivo ZIP/).setInputFiles({
      name: "synthetic.zip",
      mimeType: "application/zip",
      buffer: Buffer.from("Synthetic mocked archive"),
    });
    await dialog
      .getByRole("button", { name: "Subir archivo", exact: true })
      .click();
    await expect(dialog.getByText("No se guardó ninguna carga")).toBeVisible();
    await expect(
      dialog.getByText("100 registros", { exact: true }),
    ).toBeVisible();
    await dialog.screenshot({
      path: info.outputPath(`pretemporal-errors-${width}.png`),
    });
    const bounds = await dialog.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(900);
    await dialog
      .getByRole("button", { name: "Subir archivo", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByText("Carga completada. Ya puedes consultar los registros."),
    ).toBeVisible();
    await page.getByRole("button", { name: /Pendientes/ }).click();
    await expect(
      page.getByRole("cell", { name: "PENDIENTE", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Ver registro 1" }).click();
    await expect(page.getByRole("dialog")).toContainText(
      "synthetic.csv · fila 2",
    );
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Ver registro 1" }),
    ).toBeFocused();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    ).toBe(true);
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(unexpected).toEqual([]);
    expect(attempt).toBe(2);
  });
}
