import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import type { components } from "../../../frontend/src/contract";
import { syntheticMe } from "../../../frontend/src/features/masters/testFixtures";

type Batch = components["schemas"]["WorkloadBatch"];
type Source = components["schemas"]["WorkloadSource"];
const loadId = "10000000-0000-4000-8000-000000000001";
const batchId = "10000000-0000-4000-8000-000000000002";
const groupId = "a".repeat(64);
const source: Source = {
  master_id: "10000000-0000-4000-8000-000000000003",
  id: "10000000-0000-4000-8000-000000000004",
  kind: "source",
  period: "2026-10",
  name: "Backs sintéticos octubre.csv",
  sha256: "b".repeat(64),
};
const load = {
  id: loadId,
  filename: "PSI_synthetic_20261105.zip",
  created_at: "2026-11-05T13:00:00Z",
  files: 1,
  counts: { recepcionados: 5, pendientes: 1, otros: 0 },
  omitted_records: 1,
  headers: ["Ticket", "estado", "requerimiento", "Quiebre", "Extra"],
};
const counts = { com: 3, non_com: 1, unmatched: 1, ambiguous: 1 };
const received = { com: 2, non_com: 1, unmatched: 1, ambiguous: 1 };
const filename = "Cargas_20261105_BACK-A_aaaaaaaaaaaa.csv";
const csv = Buffer.from(
  "\ufeffTicket,estado,requerimiento,Quiebre,Extra\r\nSYN-1,Recepcionado,REQ-1,BACK-A,\r\nSYN-1,Recepcionado,REQ-2,BACK-A,'=1+1\r\n",
);

for (const width of [1440, 390]) {
  test(`Cargas ${width}: consulta sin generación, descarga diferida y permisos`, async ({
    page,
  }, info) => {
    test.setTimeout(90000);
    const origin = process.env.INC001_BASE_URL!;
    expect(origin).toBe("http://127.0.0.1:15177");
    const archive = execFileSync(
      resolve(info.config.rootDir, "../../../backend/.venv/Scripts/python.exe"),
      [
        "-c",
        "import io,sys,zipfile; b=io.BytesIO(); z=zipfile.ZipFile(b,'w'); z.writestr(sys.argv[1],sys.stdin.buffer.read()); z.close(); sys.stdout.buffer.write(b.getvalue())",
        filename,
      ],
      { input: csv, stdio: ["pipe", "pipe", "pipe"] },
    );
    let ready = false;
    let allowExport = true;
    let reason: string | null = null;
    let failurePending = true;
    let currentSource = source;
    const posts: unknown[] = [];
    const downloads: string[] = [];
    const unexpected: string[] = [];
    const batch = (): Batch => ({
      id: batchId,
      load_id: loadId,
      filename: load.filename,
      created_at: load.created_at,
      source: currentSource,
      counts,
      received_counts: received,
      record_count: 2,
      groups: [{ id: groupId, name: "BACK-A", filename, record_count: 2 }],
      download_allowed: allowExport,
    });
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith("/api/")) return route.continue();
      const path = url.pathname.replace("/api/v1", "");
      const method = request.method();
      if (method === "GET" && path === "/auth/me")
        return route.fulfill({ json: syntheticMe });
      if (method === "POST" && path === "/auth/activity")
        return route.fulfill({ json: { session: syntheticMe.session } });
      if (method === "GET" && path === "/auth/csrf")
        return route.fulfill({ json: { csrf_token: "synthetic-workload" } });
      if (method === "GET" && path === "/users/access-request-options")
        return route.fulfill({
          json: { can_review_access_requests: false, areas: [] },
        });
      if (
        method === "GET" &&
        ["/masters", "/jobs", "/notifications"].includes(path)
      )
        return route.fulfill({
          json: {
            count: 0,
            unread_count: 0,
            results: [],
            next: null,
            previous: null,
          },
        });
      if (method === "GET" && path === "/masters/home-summary")
        return route.fulfill({
          json: {
            readable_masters_total: 0,
            drafts: { total: 0, items: [] },
            imports: { total: 0, items: [] },
            recent_versions: { total: 0, items: [] },
          },
        });
      if (method === "GET" && path === "/notifications/changes")
        return route.fulfill({
          json: { cursor: "synthetic", reset: false, changed: false },
        });
      if (method === "GET" && path === "/notifications/events")
        return route.fulfill({
          status: 503,
          json: { code: "service_unavailable" },
        });
      if (method === "GET" && path === "/workloads/pretemporal")
        return route.fulfill({ json: { count: 1, results: [load] } });
      if (method === "GET" && path === `/workloads/pretemporal/${loadId}/rows`)
        return route.fulfill({
          json: {
            batch: load,
            count: 1,
            results: [
              {
                position: 1,
                ticket: "SYN-1",
                category: "recepcionados",
                source_file: "synthetic.csv",
                source_row: 2,
                values: ["SYN-1", "Recepcionado", "REQ-1", "BACK-A", ""],
              },
            ],
          },
        });
      if (
        method === "GET" &&
        path === `/workloads/pretemporal/${loadId}/classification`
      )
        return route.fulfill({
          json: {
            load_id: loadId,
            source: reason ? null : currentSource,
            reason,
            counts: reason
              ? { com: 0, non_com: 0, unmatched: 0, ambiguous: 0 }
              : counts,
            received_counts: received,
            eligible_count: reason ? 0 : 2,
            can_generate: !reason && allowExport,
            groups: reason ? [] : batch().groups,
          },
        });
      if (method === "POST" && path === "/workloads/batches") {
        posts.push(request.postDataJSON());
        if (failurePending) {
          failurePending = false;
          if (width === 390) return route.abort("failed");
          currentSource = {
            ...source,
            id: "10000000-0000-4000-8000-000000000005",
            sha256: "c".repeat(64),
          };
          return route.fulfill({
            status: 409,
            json: {
              code: "conflict",
              message:
                "La maestra vigente cambió. Actualiza el resumen antes de generar.",
            },
          });
        }
        ready = true;
        return route.fulfill({
          status: width === 390 ? 200 : 201,
          json: { batch: batch(), reused: width === 390 },
        });
      }
      if (method === "GET" && path === "/workloads/batches")
        return route.fulfill({
          json: { count: ready ? 1 : 0, results: ready ? [batch()] : [] },
        });
      if (method === "GET" && path === `/workloads/batches/${batchId}`)
        return route.fulfill({ json: batch() });
      if (
        method === "GET" &&
        path === `/workloads/batches/${batchId}/download`
      ) {
        const group = url.searchParams.get("group");
        expect(group === null || group === groupId).toBe(true);
        expect(allowExport).toBe(true);
        downloads.push(group ?? "zip");
        return route.fulfill({
          status: 200,
          contentType: group ? "text/csv; charset=utf-8" : "application/zip",
          body: group ? csv : archive,
          headers: { "Cache-Control": "no-store" },
        });
      }
      unexpected.push(`${method} ${path}`);
      return route.fulfill({
        status: 503,
        json: { code: "service_unavailable" },
      });
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/workloads/pretemporal");
    await page.getByRole("button", { name: /PSI_synthetic_20261105/ }).click();
    await expect(
      page.getByRole("heading", { name: "Clasificación del ZIP" }),
    ).toHaveCount(0);
    for (const dark of [false, true]) {
      const theme = page.locator(".topbar .theme-button");
      if ((await theme.getAttribute("aria-pressed")) !== String(dark))
        await theme.click();
      await page
        .getByRole("button", { name: "Ver registro 1", exact: true })
        .click();
      const dialog = page.getByRole("dialog", {
        name: "Detalle del registro 1",
        exact: true,
      });
      await expect(dialog).toBeVisible();
      await expect(dialog.locator(".pretemporal-detail dt")).toHaveText(
        load.headers,
      );
      await expect(dialog.locator(".pretemporal-detail dd")).toHaveText([
        "SYN-1",
        "Recepcionado",
        "REQ-1",
        "BACK-A",
        "—",
      ]);
      await expect
        .poll(() =>
          dialog.evaluate((node) => {
            const box = node.getBoundingClientRect();
            return (
              box.x >= 0 &&
              box.right <= innerWidth + 1 &&
              box.y >= 0 &&
              box.bottom <= innerHeight + 1
            );
          }),
        )
        .toBe(true);
      const box = await dialog.boundingBox();
      expect(box!.width).toBeGreaterThan(width === 1440 ? 1000 : 320);
      expect(
        await dialog
          .locator(".pretemporal-detail")
          .evaluate(
            (node) =>
              getComputedStyle(node).gridTemplateColumns.split(" ").length,
          ),
      ).toBe(width === 1440 ? 3 : 1);
      const close = dialog
        .locator(".modal-footer")
        .getByRole("button", { name: "Cerrar", exact: true });
      await expect(close).toBeInViewport();
      await dialog.screenshot({
        path: info.outputPath(
          `workload-${width}-${dark ? "dark" : "light"}-record.png`,
        ),
      });
      if (width === 390) {
        await page.setViewportSize({ width: 320, height: 900 });
        await expect
          .poll(() =>
            dialog.evaluate((node) => {
              const box = node.getBoundingClientRect();
              return (
                box.x >= 0 &&
                box.right <= innerWidth + 1 &&
                box.bottom <= innerHeight + 1 &&
                node.scrollWidth <= node.clientWidth + 1
              );
            }),
          )
          .toBe(true);
        await expect(close).toBeInViewport();
        await expect
          .poll(() =>
            dialog
              .locator(".pretemporal-record-origin > div")
              .evaluate((node) => node.getBoundingClientRect().width),
          )
          .toBeGreaterThanOrEqual(130);
        await dialog.screenshot({
          path: info.outputPath(
            `workload-320-${dark ? "dark" : "light"}-record.png`,
          ),
        });
        await page.setViewportSize({ width, height: 900 });
      }
      await close.click();
      await expect(dialog).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Ver registro 1", exact: true }),
      ).toBeFocused();
    }
    await page.goto("/workloads/reports");
    await expect(
      page.getByRole("heading", { name: "Cargas de Trabajo", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Generar|Subir/ }),
    ).toHaveCount(0);
    const loadDetails = page.locator("details.workload-batch");
    await expect(loadDetails).toHaveCount(1);
    await expect(loadDetails).not.toHaveAttribute("open");
    await loadDetails.locator(":scope > summary").focus();
    await page.keyboard.press("Enter");
    await expect(loadDetails).toHaveAttribute("open", "");
    await expect(
      loadDetails.getByRole("heading", { name: "Clasificación del ZIP" }),
    ).toBeVisible();
    const distribution = loadDetails.locator(
      ".workload-classification-counts > div",
    );
    await expect(distribution.locator("dt")).toHaveText([
      "COM",
      "No COM",
      "Sin coincidencia",
      "Coincidencia ambigua",
    ]);
    await expect(distribution.locator("dd")).toHaveText(["3", "1", "1", "1"]);
    await expect(loadDetails).toContainText("2 recepcionados COM disponibles");
    expect(posts).toEqual([]);
    expect(ready).toBe(false);
    const backDetails = loadDetails.locator("details.workload-back");
    await expect(backDetails).toHaveCount(1);
    await expect(backDetails).not.toHaveAttribute("open");
    await expect(loadDetails).toContainText(source.name);
    await loadDetails.screenshot({
      path: info.outputPath(`workload-${width}-backs-collapsed.png`),
    });
    await backDetails.locator(":scope > summary").focus();
    await page.keyboard.press("Space");
    const table = backDetails.getByRole("table", {
      name: "Archivos de BACK-A",
    });
    await expect(table).toBeVisible();
    await expect(table.getByRole("columnheader")).toHaveText([
      "Quiebre / Back",
      "Archivo CSV",
      "Registros",
      "Acciones",
    ]);
    await expect(
      table.getByRole("cell", { name: filename, exact: true }),
    ).toBeVisible();
    expect(posts).toEqual([]);
    await table
      .getByRole("button", { name: "Descargar CSV de BACK-A", exact: true })
      .click();
    if (width === 390) {
      await expect(loadDetails).toContainText(
        "No recibimos la confirmación para descargar",
      );
    } else {
      await expect(loadDetails).toContainText("La maestra vigente cambió");
      await expect(
        loadDetails.getByRole("button", { name: /Descargar/ }),
      ).toHaveCount(0);
      const refreshed = page.waitForResponse(
        (response) =>
          response.url().endsWith("/classification") &&
          response.request().method() === "GET",
      );
      await loadDetails
        .getByRole("button", { name: "Actualizar cruce", exact: true })
        .click();
      await refreshed;
      await expect(backDetails).toHaveCount(1);
      if (
        !(await backDetails.evaluate(
          (node) => (node as HTMLDetailsElement).open,
        ))
      )
        await backDetails.locator(":scope > summary").click();
      await expect(
        table.getByRole("button", {
          name: "Descargar CSV de BACK-A",
          exact: true,
        }),
      ).toBeVisible();
    }
    const csvEvent = page.waitForEvent("download");
    await (
      width === 390
        ? loadDetails.getByRole("button", {
            name: "Reintentar descarga",
            exact: true,
          })
        : table.getByRole("button", {
            name: "Descargar CSV de BACK-A",
            exact: true,
          })
    ).click();
    const csvDownload = await csvEvent;
    expect(csvDownload.suggestedFilename()).toBe(filename);
    expect(readFileSync((await csvDownload.path())!)).toEqual(csv);
    expect(posts).toEqual([
      { load_id: loadId, source },
      { load_id: loadId, source: currentSource },
    ]);
    const zipEvent = page.waitForEvent("download");
    await loadDetails
      .getByRole("button", { name: "Descargar todos los CSV", exact: true })
      .click();
    const zipDownload = await zipEvent;
    expect(zipDownload.suggestedFilename()).toBe(
      `cargas-trabajo-${batchId}.zip`,
    );
    expect(readFileSync((await zipDownload.path())!)).toEqual(archive);
    expect(posts).toHaveLength(2);
    expect(downloads).toEqual([groupId, "zip"]);
    for (const dark of [false, true]) {
      const theme = page.locator(".topbar .theme-button");
      if ((await theme.getAttribute("aria-pressed")) !== String(dark))
        await theme.click();
      if (dark) await page.emulateMedia({ reducedMotion: "reduce" });
      if (
        !(await loadDetails.evaluate(
          (node) => (node as HTMLDetailsElement).open,
        ))
      )
        await loadDetails.locator(":scope > summary").click();
      await expect(backDetails).toHaveCount(1);
      if (
        !(await backDetails.evaluate(
          (node) => (node as HTMLDetailsElement).open,
        ))
      )
        await backDetails.locator(":scope > summary").click();
      await expect(table).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth + 1,
          ),
        )
        .toBe(true);
      await expect(page.locator("dialog[open]")).toHaveCount(0);
      await page
        .getByRole("heading", { name: "Cargas de Trabajo", exact: true })
        .click();
      await page.mouse.move(0, 0);
      await expect(page.getByRole("tooltip")).toHaveCount(0);
      await expect
        .poll(
          () =>
            page.evaluate(
              () =>
                document.getAnimations().filter((animation) => {
                  const effect = animation.effect as KeyframeEffect | null;
                  const target = effect?.target;
                  const timing = effect?.getComputedTiming();
                  if (
                    !(target instanceof Element) ||
                    !target.checkVisibility() ||
                    animation.playState !== "running" ||
                    !timing ||
                    timing.progress === null ||
                    !Number.isFinite(Number(timing.endTime))
                  )
                    return false;
                  for (
                    let ancestor: Element | null = target;
                    ancestor;
                    ancestor = ancestor.parentElement
                  ) {
                    if (
                      ancestor instanceof HTMLDetailsElement &&
                      !ancestor.open &&
                      !ancestor
                        .querySelector(":scope > summary")
                        ?.contains(target)
                    )
                      return false;
                  }
                  return true;
                }).length,
            ),
          { timeout: 5000 },
        )
        .toBe(0);
      const visualState = await page.evaluate(() => ({
        modalCount: document.querySelectorAll("dialog[open]").length,
        topLayer: Array.from(document.querySelectorAll(":modal")).map(
          (node) => ({ tag: node.tagName, className: node.className }),
        ),
        backgrounds: [
          document.body,
          document.querySelector(".workloads-page"),
          document.querySelector(".workload-batch"),
        ]
          .filter((node): node is Element => !!node)
          .map((node) => ({
            tag: node.tagName,
            className: node.className,
            background: getComputedStyle(node).backgroundColor,
            position: getComputedStyle(node).position,
            opacity: getComputedStyle(node).opacity,
            filter: getComputedStyle(node).filter,
          })),
      }));
      await info.attach(`visual-state-${width}-${dark ? "dark" : "light"}`, {
        body: JSON.stringify(visualState),
        contentType: "application/json",
      });
      await page.screenshot({
        path: info.outputPath(
          `workload-${width}-${dark ? "dark-reduced" : "light"}-files.png`,
        ),
        fullPage: true,
      });
    }
    allowExport = false;
    await page.reload();
    await expect(loadDetails).not.toHaveAttribute("open");
    await loadDetails.locator(":scope > summary").click();
    await expect(loadDetails).toContainText(
      "La descarga requiere permiso de exportación vigente.",
    );
    await backDetails.locator(":scope > summary").click();
    await expect(backDetails).toContainText("Descarga no disponible");
    await expect(
      loadDetails.getByRole("button", { name: /Descargar/ }),
    ).toHaveCount(0);
    reason =
      "No hay una fuente vigente de Backs Agrupados disponible con tus permisos.";
    await page.reload();
    await expect(loadDetails).not.toHaveAttribute("open");
    await loadDetails.locator(":scope > summary").click();
    await expect(loadDetails).toContainText(reason);
    await expect(loadDetails.locator("dl")).toHaveCount(0);
    await expect(loadDetails.locator("details.workload-back")).toHaveCount(0);
    await expect(
      loadDetails.getByRole("button", { name: /Descargar/ }),
    ).toHaveCount(0);
    expect(posts).toHaveLength(2);
    expect(downloads).toHaveLength(2);
    expect(unexpected).toEqual([]);
  });
}
