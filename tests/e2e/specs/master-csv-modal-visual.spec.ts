import { test, expect, type Locator, type Page } from "@playwright/test";
import {
  syntheticDraft,
  syntheticImport,
  syntheticMaster,
  syntheticMe,
} from "../../../frontend/src/features/masters/testFixtures";

const origin = "http://127.0.0.1:15177";
test.skip(
  process.env.INC001_BASE_URL !== origin,
  "Requires isolated frontend preview",
);
const masterPath = `/masters/${syntheticMaster.id}`;
const importPath = `${masterPath}/drafts/${syntheticDraft.id}/imports/${syntheticImport.id}`;

async function contained(page: Page, dialog: Locator) {
  const viewport = page.viewportSize()!;
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
  const layout = await dialog.evaluate((node) => {
    const body = node.querySelector<HTMLElement>(".modal-body")!;
    const footer = node.querySelector<HTMLElement>(".modal-footer")!;
    return {
      pageFits: document.documentElement.scrollWidth <= innerWidth,
      bodyFits: body.scrollWidth <= body.clientWidth,
      footerVisible: footer.getBoundingClientRect().bottom <= innerHeight,
    };
  });
  expect(layout).toEqual({
    pageFits: true,
    bodyFits: true,
    footerVisible: true,
  });
}

const viewports = {
  desktop: [
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ],
  mobile: [
    { width: 390, height: 844 },
    { width: 320, height: 640 },
  ],
};

for (const mode of ["desktop", "mobile"] as const) {
  test(`Modal CSV amplio con error, muestra y teclado: ${mode}`, async ({
    browser,
  }, info) => {
    test.setTimeout(90_000);
    expect(process.env.INC001_BASE_URL).toBe(origin);
    const mobile = mode === "mobile";
    const fields = [
      ...syntheticDraft.schema.fields,
      ...Array.from({ length: 20 }, (_, index) => ({
        ...syntheticDraft.schema.fields[1],
        id: `visual-field-${index}`,
        source_name: `Columna_${index + 1}`,
        label: `Columna ${index + 1}`,
      })),
    ];
    const schema = { ...syntheticDraft.schema, fields };
    const preview = {
      ...syntheticImport,
      schema,
      row_count: 50,
      error_count: 0,
      warning_count: 1,
      can_confirm: true,
      diagnostics: [
        {
          code: "blank_value",
          severity: "warning",
          field_ids: [fields[1].id],
          count: 1,
        },
      ],
      observation_summary: {
        error_type_count: 0,
        warning_type_count: 1,
        error_record_count: 0,
        warning_record_count: 1,
        affected_record_count: 1,
        groups: [
          {
            code: "blank_value",
            severity: "warning",
            record_count: 1,
            occurrence_count: 1,
            row_numbers: [3],
            fields: [fields[1].source_name],
          },
        ],
      },
    };
    for (const viewport of viewports[mode]) {
      const page = await browser.newPage({
        viewport,
        reducedMotion: mobile ? "reduce" : "no-preference",
        locale: "es-PE",
      });
      try {
        const unexpected: string[] = [];
        let preparationCalls = 0;
        let delayedPreparation: Promise<void> | undefined;
        let delayedMaster: Promise<void> | undefined;
        await page.route("**/*", async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (url.origin !== origin) return route.abort();
          if (!url.pathname.startsWith("/api/")) return route.continue();
          const path = url.pathname.replace("/api/v1", "");
          if (path === "/auth/me") return route.fulfill({ json: syntheticMe });
          if (path === "/masters/home-summary")
            return route.fulfill({
              json: {
                readable_masters_total: 1,
                drafts: { total: 0, items: [] },
                imports: { total: 0, items: [] },
                recent_versions: { total: 0, items: [] },
              },
            });
          if (path === "/masters")
            return route.fulfill({
              json: {
                count: 1,
                results: [syntheticMaster],
                next: null,
                previous: null,
              },
            });
          if (path === "/auth/activity")
            return route.fulfill({ json: { session: syntheticMe.session } });
          if (path === "/auth/csrf")
            return route.fulfill({
              json: { csrf_token: "synthetic-csv-visual" },
            });
          if (path === "/users/access-request-options")
            return route.fulfill({
              json: { can_review_access_requests: false, areas: [] },
            });
          if (path === "/notifications/changes")
            return route.fulfill({
              json: { cursor: "visual", reset: false, changed: false },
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
          if (path === masterPath) {
            await delayedMaster;
            return route.fulfill({ json: syntheticMaster });
          }
          if (path === `${masterPath}/periods`)
            return route.fulfill({ json: { results: [] } });
          if (
            path === `${masterPath}/csv-imports` &&
            request.method() === "POST"
          ) {
            preparationCalls++;
            await delayedPreparation;
            if (preparationCalls === 1)
              return route.fulfill({
                json: {
                  status: "rejected",
                  summary: {
                    row_count: 120,
                    error_count: 97,
                    warning_count: 400,
                    is_valid: false,
                  },
                  diagnostics: [
                    {
                      code: "period_mismatch",
                      severity: "error",
                      count: 2,
                      message:
                        "El periodo de las filas no coincide con el periodo seleccionado.",
                      row_numbers: [3, 7],
                      fields: ["Periodo"],
                    },
                    ...Array.from({ length: 19 }, (_, index) => ({
                      code: "duplicate_key",
                      severity: "error",
                      count: 1,
                      message: "Hay filas que repiten la clave.",
                      row_numbers: [index + 8, index + 9],
                      fields: ["Código"],
                    })),
                  ],
                  observation_summary: {
                    error_type_count: 2,
                    warning_type_count: 1,
                    error_record_count: 100,
                    warning_record_count: 60,
                    affected_record_count: 100,
                    groups: [
                      {
                        code: "duplicate_key",
                        severity: "error",
                        record_count: 100,
                        occurrence_count: 95,
                        row_numbers: [8, 9, 10],
                        fields: ["Código"],
                      },
                      {
                        code: "period_mismatch",
                        severity: "error",
                        record_count: 2,
                        occurrence_count: 2,
                        row_numbers: [3, 7],
                        fields: ["Periodo"],
                      },
                      {
                        code: "blank_value",
                        severity: "warning",
                        record_count: 60,
                        occurrence_count: 400,
                        row_numbers: [5],
                        fields: ["Descripción"],
                      },
                    ],
                  },
                },
              });
            return route.fulfill({
              status: 201,
              json: {
                status: "ready",
                master_revision: 2,
                draft: {
                  ...syntheticDraft,
                  schema,
                  validation_summary: {
                    ...syntheticDraft.validation_summary,
                    row_count: 0,
                  },
                },
                import: preview,
              },
            });
          }
          if (path === `${importPath}/rows/query`)
            return route.fulfill({
              json: {
                context: { revision: preview.revision, schema_id: schema.id },
                results: Array.from({ length: 5 }, (_, index) => ({
                  id: `row-visual-${index}`,
                  source_row_number: index + 2,
                  values: Object.fromEntries(
                    fields.map((field) => [
                      field.id,
                      field.id === fields[0].id
                        ? `QA-${index + 1}`
                        : "Dato sintético",
                    ]),
                  ),
                })),
              },
            });
          unexpected.push(`${request.method()} ${path}`);
          return route.fulfill({
            status: 503,
            json: { code: "service_unavailable" },
          });
        });
        await page.goto(origin + masterPath);
        if (mobile)
          await page
            .getByRole("button", { name: "Activar tema oscuro" })
            .click();
        const trigger = page.getByRole("button", {
          name: "Importar CSV",
          exact: true,
        });
        await trigger.click();
        const dialog = page.getByRole("dialog", {
          name: "Importar CSV",
          exact: true,
        });
        await expect(dialog).toBeVisible();
        await contained(page, dialog);
        const width = (await dialog.boundingBox())!.width;
        expect(width).toBeGreaterThan(mobile ? viewport.width - 32 : 800);
        await page.screenshot({
          path: info.outputPath(`initial-${viewport.width}.png`),
          animations: "disabled",
        });

        const input = dialog.getByLabel("Archivo CSV", { exact: true });
        const submit = dialog.getByRole("button", {
          name: "Subir archivo",
          exact: true,
        });
        await expect(dialog.getByRole("radio")).toHaveCount(0);
        await dialog
          .getByLabel("Periodo del borrador", { exact: true })
          .fill("2026-10");
        await expect(dialog.getByText("202610", { exact: true })).toBeVisible();
        const attach = (name: string) =>
          input.setInputFiles({
            name,
            mimeType: "text/csv",
            buffer: Buffer.from("Codigo,Periodo\nQA,202610"),
          });
        await attach("invalido.xlsx");
        await expect(dialog.getByRole("alert")).toContainText(
          "Archivo no compatible",
        );
        await expect(
          dialog.getByText(/Selecciona un CSV no vacío/),
        ).toBeVisible();
        await expect(submit).toBeDisabled();
        expect(preparationCalls).toBe(0);
        await attach("malformado.csv");
        const idleButton = (await submit.boundingBox())!;
        let resumePreparation!: () => void;
        delayedPreparation = new Promise<void>((resolve) => {
          resumePreparation = resolve;
        });
        try {
          await submit.click();
          const spinner = submit.locator(".master-csv-spinner");
          await expect(spinner).toBeVisible();
          await expect(submit).toHaveAttribute("aria-busy", "true");
          await expect(
            dialog.getByRole("status").filter({
              hasText:
                /Preparando validación|Subiendo archivo|Validando el CSV/,
            }),
          ).toBeVisible();
          await expect(spinner).toHaveCSS(
            "animation-name",
            mobile ? "none" : "master-csv-spin",
          );
          if (!mobile)
            await expect(spinner).toHaveCSS("animation-duration", "0.85s");
          const busyButton = (await submit.boundingBox())!;
          expect(
            Math.abs(
              busyButton.x + busyButton.width - idleButton.x - idleButton.width,
            ),
          ).toBeLessThanOrEqual(1);
          if (mobile)
            expect(
              Math.abs(
                busyButton.y +
                  busyButton.height -
                  idleButton.y -
                  idleButton.height,
              ),
            ).toBeLessThanOrEqual(1);
          await contained(page, dialog);
          await page.screenshot({
            path: info.outputPath(`loading-${viewport.width}.png`),
            animations: "disabled",
          });
        } finally {
          resumePreparation();
        }
        const rejected = dialog.getByRole("region", {
          name: "Resultado de la revisión",
        });
        await expect(
          rejected.getByRole("heading", { name: "No se creó ningún borrador" }),
        ).toBeVisible();
        await expect(
          rejected.getByText("2 tipos", { exact: true }),
        ).toBeVisible();
        await expect(
          rejected.getByText(/100 registros afectados en total/),
        ).toBeVisible();
        const observations = rejected.getByRole("list", {
          name: "Observaciones del archivo",
        });
        await expect(observations.getByRole("listitem")).toHaveCount(3);
        await expect(
          observations.getByText("Claves duplicadas", { exact: true }),
        ).toHaveCount(1);
        await expect(observations).toHaveCSS("overflow-y", "visible");
        await expect(
          dialog.getByRole("button", { name: "Confirmar carga" }),
        ).toHaveCount(0);
        await expect(
          dialog.getByRole("button", { name: "Abrir revisión completa" }),
        ).toHaveCount(0);
        await expect(submit).toBeEnabled();
        await expect(dialog.locator(".master-period-feedback")).toBeFocused();
        await contained(page, dialog);
        await page.screenshot({
          path: info.outputPath(`error-${viewport.width}.png`),
          animations: "disabled",
        });
        const periodDetails = observations
          .locator("details")
          .filter({ hasText: "Periodo incorrecto" });
        await expect(periodDetails).not.toHaveAttribute("open", "");
        await periodDetails.locator("summary").press("Enter");
        await expect(periodDetails).toHaveAttribute("open", "");
        await expect(
          periodDetails.getByText("3, 7", { exact: true }),
        ).toBeVisible();
        await expect(
          periodDetails.getByText("Periodo", { exact: true }),
        ).toBeVisible();
        await periodDetails.locator("summary").scrollIntoViewIfNeeded();
        await page.screenshot({
          path: info.outputPath(`error-detail-${viewport.width}.png`),
          animations: "disabled",
        });

        await attach("muestra.csv");
        await submit.click();
        const sample = dialog.getByRole("table", {
          name: "Primeras filas del archivo importado",
        });
        await expect(sample.getByText("QA-1", { exact: true })).toBeVisible();
        await expect(sample.getByRole("row")).toHaveCount(6);
        await expect(
          dialog.getByRole("button", { name: "Confirmar carga" }),
        ).toBeDisabled();
        expect(
          await sample.evaluate(
            (table) =>
              table.parentElement!.scrollWidth >
              table.parentElement!.clientWidth,
          ),
        ).toBe(true);
        await contained(page, dialog);
        await expect(dialog.locator(".master-period-feedback")).toBeFocused();
        const summary = dialog.getByRole("heading", {
          name: "Resultado del archivo",
          exact: true,
        });
        await expect
          .poll(() =>
            summary.evaluate((heading) => {
              const body = heading
                .closest(".modal-body")!
                .getBoundingClientRect();
              const counts = heading.closest("section")!.querySelector("dl")!;
              return (
                heading.getBoundingClientRect().top >= body.top - 1 &&
                counts.getBoundingClientRect().bottom <= body.bottom + 1
              );
            }),
          )
          .toBe(true);
        await page.screenshot({
          path: info.outputPath(`review-summary-${viewport.width}.png`),
          animations: "disabled",
        });
        await sample.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: info.outputPath(`review-table-${viewport.width}.png`),
          animations: "disabled",
        });
        for (let tab = 0; tab < 9; tab++) {
          await page.keyboard.press("Tab");
          expect(
            await dialog.evaluate((node) =>
              node.contains(document.activeElement),
            ),
          ).toBe(true);
        }
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        await expect(trigger).toBeFocused();
        if (viewport.width === 1440) {
          await trigger.click();
          await expect(dialog).toBeVisible();
          let resume!: () => void;
          delayedMaster = new Promise<void>((resolve) => {
            resume = resolve;
          });
          try {
            await page.keyboard.press("Escape");
            await expect(dialog).toHaveCount(0);
            await expect(trigger).toBeDisabled();
            const breadcrumb = page
              .getByRole("navigation", { name: "Ruta de Maestras" })
              .getByRole("link", { name: "Maestras", exact: true });
            await breadcrumb.focus();
            await page.keyboard.press("ArrowRight");
            resume();
            await expect(trigger).toBeEnabled();
            await expect(breadcrumb).toBeFocused();
          } finally {
            resume();
          }
        }
        expect(preparationCalls).toBe(2);
        expect(unexpected).toEqual([]);
      } finally {
        await page.close();
      }
    }
  });
}
