import {
  checkExcelEntryVisual,
  checkExcelMobileFinal,
  checkMasterWorkspaceBar,
} from "./master-sheet-v2-entry-visual";
import { checkExcelV2VisualFix } from "./master-sheet-v2-visual-fix";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { components } from "../../frontend/src/contract";
import {
  syntheticMaster,
  syntheticDraft,
  syntheticSource,
  syntheticVersion,
  syntheticImport,
  masterId,
  draftId,
  keyId,
  textId,
  periodId,
} from "../../frontend/src/features/masters/testFixtures";
import { fillSecret, textContrastSample } from "./sensitive";
import {
  syntheticThousandFacetScenario,
  syntheticFilterKey,
  syntheticRowsQueryResult,
  syntheticFacetQueryResult,
  type SyntheticQueryContext,
} from "./master-sheet-v2-synthetic";
import {
  checkFacetPagesAndCancel,
  checkUndoHistoryStopsAtCleanPage,
  checkGuardedMockSaveContinuation,
} from "./master-sheet-interaction";

type Selection = components["schemas"]["MasterColumnFilterSelection"];
type Query = {
  page?: number;
  page_size?: number;
  expected_revision?: number;
  q?: string;
  field_id?: string;
  value_search?: string;
  cursor?: string;
  column_filters?: Record<string, string>;
  column_filters_v2?: { version: 2; columns: Record<string, Selection> };
  sort?: {
    field_id: string;
    direction: "asc" | "desc";
    nulls: "first" | "last";
  };
};

export async function checkExcelV2MockFocus(page: Page, info: TestInfo) {
  page.setDefaultTimeout(10_000);
  const fixture = JSON.parse(
    readFileSync(process.env.INC001_FIXTURES!, "utf8"),
  );
  const actor = fixture.profiles.master_owner;
  const schemaId = randomUUID(),
    sourceId = randomUUID(),
    versionId = randomUUID(),
    importId = randomUUID();
  const schema = {
    ...syntheticDraft.schema,
    id: schemaId,
    fields: syntheticDraft.schema.fields.map((field) => ({
      ...field,
      label: field.id === keyId ? "Grupo" : field.label,
    })),
  };
  const scenario = syntheticThousandFacetScenario({
    masterId,
    valueFieldId: textId,
    groupFieldId: keyId,
  });
  let revision = 1,
    batchAttempts = 0,
    rowsConflict = false,
    facetConflict = false;
  const rowRequests: Array<{ kind: string; body: Query }> = [],
    facetRequests: Query[] = [];
  const unexpectedMutations: string[] = [];
  if (process.env.INC001_EXCEL_PHASE === "visual-entry-final")
    scenario.rows[7].values[textId] =
      "QA etiqueta larga " + "L".repeat(32000 - "QA etiqueta larga ".length);
  const rowData = scenario.rows.map((row) => ({
    ...row,
    values: { ...row.values, [periodId]: "202610" } as Record<
      string,
      string | null
    >,
  }));
  const summary = {
    row_count: rowData.length,
    error_count: 0,
    warning_count: 0,
    is_valid: true,
  };
  const draft = () => ({
    ...syntheticDraft,
    revision,
    schema_id: schemaId,
    schema,
    validation_summary: summary,
  });
  const source = {
    ...syntheticSource,
    id: sourceId,
    schema_id: schemaId,
    row_count: rowData.length,
    status: "ready",
    original_period: "202609",
    period_override: "2026-10",
  };
  const version = {
    ...syntheticVersion,
    id: versionId,
    schema_id: schemaId,
    schema,
    row_count: rowData.length,
  };
  const preview = () => ({
    ...syntheticImport,
    id: importId,
    source_id: sourceId,
    revision,
    draft_revision: revision,
    schema_id: schemaId,
    schema,
    row_count: rowData.length,
    error_count: 0,
    diagnostics: [],
  });
  function matches(
    row: (typeof rowData)[number],
    body: Query,
    ignoredField?: string,
  ) {
    for (const [field, text] of Object.entries(body.column_filters ?? {}))
      if (
        field !== ignoredField &&
        !(row.values[field] ?? "").toLowerCase().includes(text.toLowerCase())
      )
        return false;
    for (const [field, selected] of Object.entries(
      body.column_filters_v2?.columns ?? {},
    )) {
      if (field === ignoredField) continue;
      const value = row.values[field] ?? null,
        key = syntheticFilterKey(masterId, field, value);
      const accepted =
        selected.mode === "values"
          ? selected.keys.includes(key)
          : selected.mode === "all"
            ? !selected.exclude_keys.includes(key)
            : ((value !== null && value.includes(selected.search)) ||
                selected.include_keys.includes(key)) &&
              !selected.exclude_keys.includes(key);
      if (!accepted) return false;
    }
    return true;
  }
  await page.route("**/api/v1/masters/**", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    const root = `/api/v1/masters/${masterId}`;
    if (!url.pathname.startsWith(root)) {
      if (request.method() === "GET") return route.continue();
      unexpectedMutations.push(request.method());
      return route.fulfill({
        status: 400,
        json: {
          code: "validation_error",
          message: "Operación bloqueada por QA",
        },
      });
    }
    const path = url.pathname.slice(root.length);
    const kind = path.includes("/sources/")
      ? "source"
      : path.includes("/versions/")
        ? "version"
        : path.includes("/imports/")
          ? "import"
          : "draft";
    const context: SyntheticQueryContext = {
      kind,
      id:
        kind === "source"
          ? sourceId
          : kind === "version"
            ? versionId
            : kind === "import"
              ? importId
              : draftId,
      schema_id: schemaId,
      revision: kind === "source" || kind === "version" ? null : revision,
    };
    if (request.method() === "POST" && path.endsWith("/rows/query")) {
      const body: Query = request.postDataJSON();
      rowRequests.push({ kind, body });
      if (rowsConflict) {
        rowsConflict = false;
        return route.fulfill({
          status: 409,
          json: { code: "conflict", message: "La lectura sintética cambió." },
        });
      }
      let selected = rowData.filter((row) => matches(row, body));
      if (body.sort) {
        const { field_id, direction, nulls } = body.sort;
        selected = [...selected].sort((a, b) => {
          const x = a.values[field_id] ?? null,
            y = b.values[field_id] ?? null;
          if (x === null || y === null)
            return x === y
              ? a.id.localeCompare(b.id)
              : x === null
                ? nulls === "first"
                  ? -1
                  : 1
                : nulls === "first"
                  ? 1
                  : -1;
          return (
            (x < y ? -1 : x > y ? 1 : a.id.localeCompare(b.id)) *
            (direction === "asc" ? 1 : -1)
          );
        });
      }
      const result = syntheticRowsQueryResult({
        context,
        allRows: rowData,
        matchingRows: selected,
        page: body.page,
        pageSize: body.page_size,
        sourceSchema: schema,
      });
      if (kind === "source")
        result.results = result.results.map((row) => ({
          ...row,
          values: { ...row.values, [periodId]: "202609" },
        }));
      return route.fulfill({ json: result });
    }
    if (request.method() === "POST" && path.endsWith("/column-values")) {
      const body: Query = request.postDataJSON();
      facetRequests.push(body);
      if (facetConflict && body.cursor) {
        facetConflict = false;
        return route.fulfill({
          status: 409,
          json: {
            code: "conflict",
            message: "Cursor sintético obsoleto. Reinicia la consulta.",
          },
        });
      }
      const field = body.field_id!,
        found = rowData.filter((row) => matches(row, body, field));
      const counts = new Map<string | null, number>();
      for (const row of found) {
        const value = row.values[field] ?? null;
        if (
          body.value_search &&
          (value === null || !value.includes(body.value_search))
        )
          continue;
        counts.set(value, (counts.get(value) ?? 0) + 1);
      }
      const values = [...counts]
        .map(([value, count]) => ({
          key: syntheticFilterKey(masterId, field, value),
          value,
          count,
        }))
        .sort((a, b) =>
          a.value === null
            ? -1
            : b.value === null
              ? 1
              : a.value < b.value
                ? -1
                : a.value > b.value
                  ? 1
                  : 0,
        );
      const offset = body.cursor ? Number(body.cursor.split(":").at(-1)) : 0;
      return route.fulfill({
        json: syntheticFacetQueryResult({
          context,
          fieldId: field,
          orderedValues: values,
          matchedRowCount: [...counts.values()].reduce((a, b) => a + b, 0),
          offset,
          nextCursor: `qa-opaque:${offset + 50}`,
        }),
      });
    }
    if (request.method() === "POST" && path.endsWith("/rows/batch")) {
      batchAttempts++;
      if (batchAttempts === 1)
        return route.fulfill({
          status: 400,
          json: {
            code: "validation_error",
            message: "Guardado sintético rechazado para verificar buffer.",
          },
        });
      const body = request.postDataJSON();
      for (const update of body.updates as Array<{
        id: string;
        values: Record<string, string | null>;
      }>) {
        const row = rowData.find((item) => item.id === update.id);
        if (row) Object.assign(row.values, update.values);
      }
      revision++;
      return route.fulfill({
        json: {
          request_id: body.request_id,
          draft_revision: revision,
          validated_revision: null,
          validation_summary: summary,
          updated_ids: body.updates.map((row: { id: string }) => row.id),
          created_ids: [],
        },
      });
    }
    if (request.method() !== "GET") {
      unexpectedMutations.push(request.method());
      return route.fulfill({
        status: 400,
        json: {
          code: "validation_error",
          message: "Mutación no prevista bloqueada por QA",
        },
      });
    }
    if (!path)
      return route.fulfill({
        json: {
          ...syntheticMaster,
          scope_id: fixture.scopes[0],
          responsible: { id: actor.id, display_name: "Responsable QA" },
          responsibles: [{ id: actor.id, display_name: "Responsable QA" }],
          available_operations: [
            "masters.read",
            "masters.edit",
            "masters.export",
          ],
        },
      });
    if (path === "/periods")
      return route.fulfill({
        json: {
          results: [
            {
              year: 2026,
              periods: [
                {
                  period: "2026-10",
                  drafts: [draft()],
                  versions: [version],
                  sources: [source],
                },
              ],
            },
          ],
        },
      });
    if (path === `/drafts/${draftId}`) return route.fulfill({ json: draft() });
    if (path === `/sources/${sourceId}`) return route.fulfill({ json: source });
    if (path === `/versions/${versionId}`)
      return route.fulfill({ json: version });
    if (path === `/drafts/${draftId}/imports/${importId}`)
      return route.fulfill({ json: preview() });
    return route.fulfill({
      status: 404,
      json: { code: "not_found", message: "Lectura no prevista en el mock QA" },
    });
  });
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
  const sourceUrl = `/masters/${masterId}/sources/${sourceId}/view`,
    editorUrl = `/masters/${masterId}/drafts/${draftId}`;
  const ready = async () => {
    await expect(page.getByRole("grid")).toBeVisible();
    await expect(page.locator(".master-cell").first()).toBeVisible();
  };
  if (process.env.INC001_EXCEL_PHASE === "workspacebar-visual") {
    await checkMasterWorkspaceBar(page, info, {
      source: sourceUrl,
      editor: editorUrl,
    });
    expect(batchAttempts).toBe(0);
    expect(unexpectedMutations).toHaveLength(0);
    return;
  }
  if (process.env.INC001_EXCEL_PHASE === "visual-mobile-min") {
    await checkExcelMobileFinal(page, info, {
      source: sourceUrl,
      editor: editorUrl,
    });
    expect(batchAttempts).toBe(0);
    expect(unexpectedMutations).toHaveLength(0);
    return;
  }
  if (process.env.INC001_EXCEL_PHASE === "visual-entry-final") {
    await checkExcelEntryVisual(
      page,
      info,
      { source: sourceUrl, editor: editorUrl },
      textId,
    );
    expect(batchAttempts).toBe(0);
    expect(unexpectedMutations).toHaveLength(0);
    return;
  }
  if (process.env.INC001_EXCEL_PHASE === "visual-fix") {
    await checkExcelV2VisualFix(page, info, editorUrl, textId);
    expect(batchAttempts).toBe(0);
    expect(unexpectedMutations).toHaveLength(0);
    return;
  }
  await page.goto(sourceUrl);
  await ready();
  await expect(
    page.locator(`td[data-field-id="${periodId}"] .master-cell`).first(),
  ).toContainText("202609");
  await checkFacetPagesAndCancel(page, {
    fieldLabel: "Descripción",
    rowsQueryCount: () => rowRequests.length,
    capture: async (panel) => {
      await panel.screenshot({
        path: info.outputPath("facetas-primera-pagina-50.png"),
      });
    },
  });
  const trigger = page.getByRole("button", {
    name: "Filtrar columna Descripción",
    exact: true,
  });
  await trigger.click();
  const panel = page.getByRole("dialog", {
    name: "Filtro de Descripción",
    exact: true,
  });
  await panel
    .getByRole("button", { name: "Cargar más valores", exact: true })
    .click();
  await expect(panel.locator(".master-facet-values li")).toHaveCount(100);
  await panel
    .getByLabel("Buscar valores", { exact: true })
    .fill("Valor QA 0999");
  await expect(panel.locator(".master-facet-values li")).toHaveCount(1);
  expect(facetRequests.at(-1)?.cursor).toBeUndefined();
  await panel.getByRole("button", { name: "Ninguno", exact: true }).click();
  await panel.locator(".master-facet-values input").check();
  await panel.getByRole("button", { name: "Aplicar", exact: true }).click();
  await expect
    .poll(() => rowRequests.at(-1)?.body.column_filters_v2?.columns[textId])
    .toEqual({ mode: "values", keys: [scenario.keys.outsideFirstPage] });
  await expect(
    page.locator(".master-cell").filter({ hasText: "Valor QA 0999" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Guardar cambios", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Limpiar filtros", exact: true })
    .click();
  await trigger.click();
  facetConflict = true;
  await panel
    .getByRole("button", { name: "Cargar más valores", exact: true })
    .click();
  await expect(panel.getByRole("alert")).toBeVisible();
  await panel.screenshot({
    path: info.outputPath("cursor-obsoleto-409-mock.png"),
  });
  await panel
    .getByRole("button", { name: "Reiniciar consulta de valores", exact: true })
    .click();
  await expect(panel.locator(".master-facet-values li")).toHaveCount(50);
  expect(facetRequests.at(-1)?.cursor).toBeUndefined();
  await panel.getByRole("button", { name: "Cancelar", exact: true }).click();
  async function chooseExact(field: string, values: string[]) {
    await page
      .getByRole("button", { name: `Filtrar columna ${field}`, exact: true })
      .click();
    const popup = page.getByRole("dialog", {
      name: `Filtro de ${field}`,
      exact: true,
    });
    await expect(
      popup.locator(".master-facet-values li").first(),
    ).toBeVisible();
    await popup.getByRole("button", { name: "Ninguno", exact: true }).click();
    for (const value of values) {
      const row = popup.locator(".master-facet-values li").filter({
        has: page
          .locator(".master-facet-value")
          .getByText(value, { exact: true }),
      });
      await row.getByRole("checkbox").check();
    }
    await popup.getByRole("button", { name: "Aplicar", exact: true }).click();
  }
  const textCells = page.locator(`td[data-field-id="${textId}"] .master-cell`);
  await chooseExact("Descripción", ["A"]);
  await expect(textCells).toHaveCount(1);
  await expect(textCells).toHaveText("A");
  await chooseExact("Descripción", ["A", "AA"]);
  await expect(textCells).toHaveCount(2);
  await chooseExact("Grupo", ["Grupo A"]);
  await expect(textCells).toHaveCount(1);
  await expect(textCells).toHaveText("AA");
  await page
    .getByRole("button", { name: "Limpiar filtros", exact: true })
    .click();
  await chooseExact("Descripción", ["Sin valor (nulo)", "Cadena vacía"]);
  await expect(textCells).toHaveCount(2);
  expect(rowRequests.at(-1)?.body.column_filters_v2?.columns[textId]).toEqual({
    mode: "values",
    keys: [scenario.keys.absentOrNull, scenario.keys.empty],
  });
  await page
    .getByRole("button", { name: "Limpiar filtros", exact: true })
    .click();
  await page.goto(editorUrl);
  await ready();
  const next = async () => {
    await page.getByRole("button", { name: "Siguiente", exact: true }).click();
  };
  const edit = async () => {
    const cell = page
      .locator(`td[data-field-id="${textId}"] .master-cell`)
      .first();
    await cell.scrollIntoViewIfNeeded();
    await cell.press("F2");
    const input = page.getByLabel("Valor de Descripción", { exact: true });
    await input.fill("QA edición local íntegra");
    await input.press("Enter");
  };
  await checkUndoHistoryStopsAtCleanPage(page, {
    editSyntheticCell: edit,
    nextPage: next,
    assertNextPageReady: async () => {
      await expect.poll(() => rowRequests.at(-1)?.body.page).toBe(2);
      await ready();
    },
  });
  await page.getByRole("button", { name: "Anterior", exact: true }).click();
  await ready();
  await checkGuardedMockSaveContinuation(page, {
    editSyntheticCell: edit,
    nextPage: next,
    assertBufferedValue: async () => {
      await expect(
        page.locator(`td[data-field-id="${textId}"] .master-cell`).first(),
      ).toContainText("QA edición local íntegra");
    },
    batchAttemptCount: () => batchAttempts,
    lastRowsRevision: () =>
      rowRequests.filter((item) => item.kind === "draft").at(-1)?.body
        .expected_revision,
    returnedRevision: 2,
    captureGuard: async (guard) => {
      await guard.screenshot({
        path: info.outputPath("guardar-continuar-descartar-guard.png"),
        animations: "disabled",
      });
      const save = guard.getByRole("button", {
        name: "Guardar y continuar",
        exact: true,
      });
      await save.hover();
      expect.soft(await textContrastSample(save)).toBeGreaterThanOrEqual(4.5);
      for (const button of await guard.getByRole("button").all())
        expect
          .soft((await button.boundingBox())!.height)
          .toBeGreaterThanOrEqual(44);
    },
  });
  // One non-mutating query conflict and explicit recovery, without another save.
  await page.goto(editorUrl);
  await ready();
  rowsConflict = true;
  await next();
  await expect(
    page.getByRole("button", { name: "Reintentar filas", exact: true }),
  ).toBeVisible();
  const beforeRecovery = batchAttempts;
  await page
    .getByRole("button", { name: "Reintentar filas", exact: true })
    .click();
  await ready();
  expect(batchAttempts).toBe(beforeRecovery);
  for (const [mode, url] of [
    ["lectura-fuente-original", sourceUrl],
    ["edicion-borrador", editorUrl],
  ] as const) {
    await page.goto(url);
    await ready();
    for (const width of [1440, 320])
      for (const theme of ["light", "dark"]) {
        await page.setViewportSize({
          width,
          height: width === 320 ? 844 : 900,
        });
        if ((await page.locator("html").getAttribute("data-theme")) !== theme)
          await page
            .getByRole("button", { name: /^Activar tema (claro|oscuro)$/ })
            .click();
        await page.locator(".master-sheet").scrollIntoViewIfNeeded();
        await page.screenshot({
          path: info.outputPath(`hoja-${mode}-${width}-${theme}.png`),
          animations: "disabled",
        });
        await page
          .getByRole("button", {
            name: "Filtrar columna Descripción",
            exact: true,
          })
          .click();
        const popup = page.getByRole("dialog", {
          name: "Filtro de Descripción",
          exact: true,
        });
        await expect(popup.locator(".master-facet-values li")).toHaveCount(50);
        await page.screenshot({
          path: info.outputPath(`filtro-${mode}-${width}-${theme}.png`),
          animations: "disabled",
        });
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        expect(
          await popup.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        await popup
          .getByRole("button", { name: "Cancelar", exact: true })
          .click();
        if (
          (width === 1440 && theme === "light") ||
          (width === 320 && theme === "dark")
        ) {
          await page
            .getByRole("button", { name: "Ampliar hoja", exact: true })
            .click();
          await page.screenshot({
            path: info.outputPath(
              `hoja-ampliada-${mode}-${width}-${theme}.png`,
            ),
            animations: "disabled",
          });
          expect
            .soft(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
            )
            .toBe(true);
          await page
            .getByRole("button", {
              name: "Salir de hoja ampliada",
              exact: true,
            })
            .press("Escape");
          const options = page.locator(".master-sheet-options");
          await options.locator(":scope > summary").click();
          await page.screenshot({
            path: info.outputPath(
              `panel-opciones-${mode}-${width}-${theme}.png`,
            ),
            animations: "disabled",
          });
          await options.locator(":scope > summary").click();
        }
      }
  }
  expect(unexpectedMutations).toHaveLength(0);
  expect(batchAttempts).toBe(2);
  writeFileSync(
    info.outputPath("conteos-focal-sin-valores.json"),
    JSON.stringify(
      {
        rowQueries: rowRequests.length,
        facetQueries: facetRequests.length,
        interceptedBatchAttempts: batchAttempts,
        finalRevision: revision,
        unexpectedMutations: unexpectedMutations.length,
      },
      null,
      2,
    ),
  );
}
