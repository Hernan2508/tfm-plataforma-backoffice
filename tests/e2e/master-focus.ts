import { expect, type Page, type TestInfo } from "@playwright/test";
import { openNavigation } from "./sensitive";
import { checkIconActions } from "./master-responsibilities";
import {
  checkReadOnlyCell,
  checkSheetKeyboard,
  checkVisibleColumns,
} from "./master-sheet-interaction";

type MasterFixture = {
  id: string;
  name: string;
  source_id: string;
  paged_source: { id: string; name: string; row_count: number };
};

export async function masterFocus(
  page: Page,
  info: TestInfo,
  master: MasterFixture,
  login: (role: string) => Promise<void>,
) {
  const base = `/masters/${master.id}`;
  const main = page.locator("main#content");
  const get = async (path: string) => {
    const response = await page.request.get(`/api/v1${path}`);
    expect(response.status(), path).toBe(200);
    return response.json();
  };
  const shot = async (name: string) => {
    if (page.viewportSize()!.width <= 600) {
      for (const pagination of await page.locator(".pagination").all()) {
        if (!(await pagination.isVisible())) continue;
        const metrics = await pagination.evaluate((element) => {
          const container = element.getBoundingClientRect();
          const buttons = Array.from(element.querySelectorAll("button")).map(
            (button) => {
              const rect = button.getBoundingClientRect();
              const range = document.createRange();
              range.selectNodeContents(button);
              return {
                width: rect.width,
                height: rect.height,
                top: rect.top,
                lines: range.getClientRects().length,
                contained:
                  rect.left >= container.left && rect.right <= container.right,
              };
            },
          );
          return {
            buttons,
            overflow: element.scrollWidth > element.clientWidth,
          };
        });
        expect(metrics.overflow, "Paginación sin overflow horizontal").toBe(
          false,
        );
        expect(metrics.buttons).toHaveLength(2);
        for (const button of metrics.buttons) {
          expect(button.width).toBeGreaterThanOrEqual(44);
          expect(button.height).toBeGreaterThanOrEqual(44);
          expect(button.lines, "Anterior/Siguiente en una sola línea").toBe(1);
          expect(button.contained).toBe(true);
        }
        expect(
          Math.abs(metrics.buttons[0].top - metrics.buttons[1].top),
        ).toBeLessThanOrEqual(2);
        expect(
          Math.abs(metrics.buttons[0].width - metrics.buttons[1].width),
        ).toBeLessThanOrEqual(2);
      }
    }
    expect(
      await main.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: info.outputPath(`${name}.png`),
      animations: "disabled",
    });
  };
  const sidebar = async () => {
    const nav = await openNavigation(page);
    const group = nav.getByRole("button", { name: "Maestras", exact: true });
    if ((await group.getAttribute("aria-expanded")) === "false")
      await group.click();
    await expect(
      nav.getByRole("link", { name: "Catálogo", exact: true }),
    ).toHaveCount(0);
    await expect(nav.locator(`a[href="${base}"]`)).toBeVisible();
    const catalog = await get("/masters");
    const links = await nav
      .locator('a[href^="/masters/"]')
      .evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("href")),
      );
    const authorized = new Set(
      catalog.results.map((item: { id: string }) => `/masters/${item.id}`),
    );
    for (const link of links.filter(
      (link) => link !== "/masters/responsibilities",
    ))
      expect(authorized.has(link)).toBe(true);
    await page.goto(base);
  };
  const periods = main.getByRole("region", {
    name: "Versiones por periodo",
    exact: true,
  });
  // section[aria-label] es una región accesible; las filas mantienen su tabla propia.
  const sourceRow = main
    .locator(".master-versions-table tbody tr")
    .filter({ hasText: master.paged_source.name });
  const verifySource = async (suffix: string) => {
    const before = await get(base + "/periods");
    const sourcePath = base + "/sources/" + master.paged_source.id + "/rows";
    const original = await get(sourcePath + "?page=1&page_size=50");
    const mutations: string[] = [];
    const record = (request: import("@playwright/test").Request) => {
      const path = new URL(request.url()).pathname;
      if (
        path.startsWith("/api/v1" + base) &&
        ["POST", "PATCH", "PUT", "DELETE"].includes(request.method())
      )
        mutations.push(path);
    };
    page.on("request", record);
    try {
      const loaded = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === "/api/v1" + sourcePath &&
          url.searchParams.get("page") === "1"
        );
      });
      await sourceRow.getByRole("link", { name: "Ver", exact: true }).click();
      await expect(page).toHaveURL(
        new RegExp(base + "/sources/" + master.paged_source.id + "/view$"),
      );
      const response = await loaded;
      expect(response.status()).toBe(200);
      const size = Number(
        new URL(response.url()).searchParams.get("page_size") ?? "50",
      );
      await expect(main.locator(".master-grid tbody tr")).toHaveCount(
        Math.min(size, 55),
      );
      await expect(main).toContainText(
        "Esta consulta no crea borradores ni importaciones",
      );
      await expect(
        main.getByRole("button", { name: "Guardar cambios", exact: true }),
      ).toHaveCount(0);
      await expect(
        main.getByRole("button", { name: "Agregar fila", exact: true }),
      ).toHaveCount(0);
      await checkReadOnlyCell(page);
      const geometry = () =>
        main.evaluate((element) => {
          const origin =
            element.getBoundingClientRect().top - element.scrollTop;
          const frame = element
            .querySelector(".master-preview-frame")!
            .getBoundingClientRect();
          const grid = element
            .querySelector(".master-grid-scroll")!
            .getBoundingClientRect();
          const pagination = element
            .querySelector(".pagination")!
            .getBoundingClientRect();
          return {
            frameTop: frame.top - origin,
            gridHeight: grid.height,
            paginationTop: pagination.top - origin,
          };
        });
      await main
        .getByRole("button", { name: "Siguiente", exact: true })
        .scrollIntoViewIfNeeded();
      const first = await geometry();
      await shot("maestras-ruta-ver-" + suffix + "-pagina1");
      const nextPage = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === "/api/v1" + sourcePath &&
          url.searchParams.get("page") === "2"
        );
      });
      await main
        .getByRole("button", { name: "Siguiente", exact: true })
        .click();
      expect((await nextPage).status()).toBe(200);
      await expect(main.locator(".master-grid tbody tr")).toHaveCount(
        Math.min(size, 55 - size),
      );
      const second = await geometry();
      for (const key of Object.keys(first) as (keyof typeof first)[])
        expect(Math.abs(first[key] - second[key]), key).toBeLessThanOrEqual(2);
      const keyField = original.schema.fields.find(
        (field: { source_name: string }) =>
          field.source_name === "Back_Office_BA",
      ).id;
      const noteField = original.schema.fields.find(
        (field: { source_name: string }) => field.source_name === "Nota_QA",
      ).id;
      let sequence = 0;
      const openFilter = async (field: string) => {
        const meta = original.schema.fields.find(
          (item: { id: string }) => item.id === field,
        );
        const trigger = main.getByRole("button", {
          name: new RegExp("^Filtrar columna " + meta.label + "(?:;|$)"),
        });
        await trigger.click();
        await expect(trigger).toBeInViewport({ ratio: 1 });
        const popup = page.getByRole("dialog", {
          name: "Filtro de " + meta.label,
          exact: true,
        });
        await expect(popup).toBeVisible();
        await expect(popup).toBeInViewport({ ratio: 1 });
        const box = (await popup.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(
          page.viewportSize()!.width,
        );
        expect(box.y + box.height).toBeLessThanOrEqual(
          page.viewportSize()!.height,
        );
        if (page.viewportSize()!.width <= 800) {
          const target = (await trigger.boundingBox())!;
          expect(target.width).toBeGreaterThanOrEqual(44);
          expect(target.height).toBeGreaterThanOrEqual(44);
          for (const button of await popup.getByRole("button").all()) {
            const rect = (await button.boundingBox())!;
            expect(rect.height).toBeGreaterThanOrEqual(44);
          }
          if (field === noteField)
            expect(
              await main
                .locator(".master-grid-scroll")
                .evaluate((element) => element.scrollLeft),
            ).toBeGreaterThan(0);
        }
        await shot(
          "maestras-popover-" + meta.label + "-" + suffix + "-" + ++sequence,
        );
        return { popup, trigger };
      };
      const filteredResponse = (
        predicate: (columns: Record<string, string>) => boolean,
      ) =>
        page.waitForResponse((response) => {
          const url = new URL(response.url());
          return (
            url.pathname === "/api/v1" + sourcePath &&
            url.searchParams.get("page") === "1" &&
            predicate(
              JSON.parse(url.searchParams.get("column_filters") ?? "{}"),
            )
          );
        });
      const apply = async (
        field: string,
        text: string,
        expectedStatus = 200,
      ) => {
        const { popup } = await openFilter(field);
        await popup.getByLabel("Contiene", { exact: true }).fill(text);
        const filtered = filteredResponse((columns) => columns[field] === text);
        await popup
          .getByRole("button", { name: "Aplicar filtro", exact: true })
          .click();
        const response = await filtered;
        expect(response.status()).toBe(expectedStatus);
        await expect(popup).not.toBeVisible();
        return response.json();
      };
      await apply(keyField, "054");
      const combined = await apply(noteField, "consulta");
      expect(combined.count).toBe(1);
      expect(combined.results[0].source_row_number).toBe(56);
      const baseline = await get(sourcePath + "?page=14&page_size=4");
      expect(combined.results[0].id).toBe(baseline.results.at(-1).id);
      await expect(main.locator(".master-grid tbody tr")).toHaveCount(1);
      const columnMenu = main.locator(".master-grid-tools summary");
      await columnMenu.click();
      await expect(
        main
          .locator(".master-column-picker")
          .getByRole("checkbox", { name: /^Nota_QA/ }),
      ).toBeDisabled();
      await shot("maestras-columna-filtrada-fija-" + suffix);
      await columnMenu.click();
      await expect(
        main.locator(
          ".master-row-number[title='Fila 56 del archivo original']",
        ),
      ).toHaveCount(1);
      await main.locator(".master-grid").scrollIntoViewIfNeeded();
      await shot("maestras-filtros-cabecera-" + suffix);
      if (suffix === "1440-light") {
        const fault = (url: URL) =>
          url.pathname === "/api/v1" + sourcePath &&
          JSON.parse(url.searchParams.get("column_filters") ?? "{}")[
            noteField
          ] === "QA error503";
        await page.route(fault, (route) =>
          route.fulfill({
            status: 503,
            json: {
              code: "service_unavailable",
              message: "QA fallo temporal de consulta",
            },
          }),
        );
        try {
          await apply(noteField, "QA error503", 503);
          await shot("maestras-filtro-error503-recuperable");
        } finally {
          await page.unroute(fault);
        }
      }
      for (const field of [noteField, keyField]) {
        const { popup } = await openFilter(field);
        const clear = popup.getByRole("button", {
          name: "Limpiar filtro",
          exact: true,
        });
        await expect(clear).toBeEnabled();
        const cleared = filteredResponse(
          (columns) =>
            columns[field] === undefined &&
            (field !== keyField || Object.keys(columns).length === 0),
        );
        await clear.click();
        expect((await cleared).status()).toBe(200);
      }
      await expect(main.locator(".master-grid tbody tr")).toHaveCount(
        Math.min(size, 55),
      );
      expect(mutations).toEqual([]);
      await main
        .getByRole("link", { name: "Volver a la maestra", exact: true })
        .click();
      await expect(page).toHaveURL(new RegExp(base + "$"));
      await openYears();
    } finally {
      page.off("request", record);
    }
    expect(await get(base + "/periods")).toEqual(before);
    expect(await get(sourcePath + "?page=1&page_size=50")).toEqual(original);
  };
  await login("master_owner");
  await sidebar();
  const sources = await get(base + "/sources");
  const blocked = sources.results
    .flatMap(
      (year: {
        periods: {
          sources: { id: string; period: string; status: string }[];
        }[];
      }) => year.periods,
    )
    .flatMap(
      (entry: { sources: { id: string; period: string; status: string }[] }) =>
        entry.sources,
    )
    .find((source: { id: string }) => source.id === master.source_id);
  expect(blocked?.status, "Fuente propia bloqueada por duplicados").toBe(
    "blocked",
  );
  const original = await get(
    base + "/sources/" + master.source_id + "/rows?page=1&page_size=50",
  );
  const openYears = async () => {
    const years = periods.locator(".master-year-group");
    await expect(years).toHaveCount(2);
    expect(await years.locator("summary").allTextContents()).toEqual([
      expect.stringMatching(/^2026/),
      expect.stringMatching(/^2025/),
    ]);
    await expect(periods.getByRole("combobox")).toHaveCount(0);
    for (const year of await years.all()) {
      if ((await year.getAttribute("open")) === null)
        await year.locator("summary").click();
    }
  };
  await expect(periods.locator(".master-year-group").first()).toHaveAttribute(
    "open",
    "",
  );
  await openYears();
  const widths = info.project.name === "desktop" ? [1440] : [390, 320];
  const theme = async (value: string) => {
    const toggle = page.getByRole("button", {
      name: value === "light" ? "Activar tema claro" : "Activar tema oscuro",
      exact: true,
    });
    if (await toggle.isVisible()) await toggle.click();
  };
  for (const width of widths) {
    await page.setViewportSize({ width, height: width <= 800 ? 844 : 900 });
    for (const value of ["light", "dark"]) {
      await theme(value);
      await expect(
        periods.getByRole("list", { name: "Leyenda de acciones", exact: true }),
      ).toBeVisible();
      await checkIconActions(page, sourceRow.locator(".table-icon-action"));
      await page.mouse.move(0, 0);
      await shot("maestras-acciones-normal-" + width + "-" + value);
      const viewAction = sourceRow.getByRole("link", {
        name: "Ver",
        exact: true,
      });
      await viewAction.hover();
      await viewAction.evaluate(async (element) => {
        await Promise.all(
          element
            .getAnimations()
            .map((animation) => animation.finished.catch(() => {})),
        );
      });
      await shot("maestras-acciones-hover-" + width + "-" + value);
      await shot("maestras-anios-" + width + "-" + value);
      expect(
        await periods.locator(".master-version-actions").evaluateAll((groups) =>
          groups.every((group) => {
            const boxes = Array.from(group.querySelectorAll("button, a")).map(
              (element) => element.getBoundingClientRect(),
            );
            return boxes.every(
              (box, index) =>
                Math.abs(box.y - boxes[0].y) <= 2 &&
                (index === 0 || box.left >= boxes[index - 1].right),
            );
          }),
        ),
      ).toBe(true);
      await verifySource(width + "-" + value);
    }
  }
  const writes: string[] = [];
  const record = (request: import("@playwright/test").Request) => {
    const path = new URL(request.url()).pathname;
    if (
      path.startsWith("/api/v1" + base) &&
      ["POST", "PATCH", "PUT", "DELETE"].includes(request.method())
    )
      writes.push(path);
  };
  page.on("request", record);
  try {
    const blockedRow = periods
      .locator("tbody tr")
      .filter({ hasText: "Octubre 2026" });
    await blockedRow
      .getByRole("button", { name: "Editar", exact: true })
      .click();
    const preparation = page.getByRole("dialog", {
      name: "Editar fuente registrada",
      exact: true,
    });
    await expect(preparation).toContainText("previsualización editable");
    const created = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/v1" + base + "/drafts" &&
        response.request().method() === "POST",
    );
    const previewed = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith("/imports") &&
        response.request().method() === "POST",
    );
    await preparation
      .getByRole("button", { name: "Preparar edición de fuente", exact: true })
      .click();
    const createdResponse = await created;
    expect(createdResponse.status()).toBe(201);
    const draft = await createdResponse.json();
    const previewResponse = await previewed;
    expect(previewResponse.status()).toBe(201);
    const preview = await previewResponse.json();
    expect(preview.source_id).toBe(master.source_id);
    expect(preview.row_count).toBe(4);
    expect(preview.can_confirm).toBe(false);
    const previewPath = base + "/drafts/" + draft.id + "/imports/" + preview.id;
    await expect(page).toHaveURL(new RegExp(previewPath + "$"));
    await expect(main.locator(".master-grid tbody tr")).toHaveCount(4);
    await expect(
      main.getByRole("button", { name: "Agregar fila", exact: true }),
    ).toBeVisible();
    const previewRows = await get(previewPath + "/rows");
    const keyboardStart = writes.length;
    await checkVisibleColumns(page, () => shot("maestras-checklist-columnas"));
    const keyboardKey = preview.schema.fields.find(
      (field: { source_name: string }) =>
        field.source_name === "Back_Office_BA",
    );
    await checkSheetKeyboard(
      page,
      previewRows.results[0].values[keyboardKey.id],
      () => shot("maestras-celda-seleccionada"),
    );
    expect(
      writes.slice(keyboardStart),
      "Visibilidad de columnas y edición cancelada son locales",
    ).toEqual([]);
    const key = preview.schema.fields.find(
      (field: { source_name: string }) =>
        field.source_name === "Back_Office_BA",
    );
    const note = preview.schema.fields.find(
      (field: { source_name: string }) => field.source_name === "Nota_QA",
    );
    expect(Boolean(key && note)).toBe(true);
    const edit = async (
      field: string,
      row: number,
      value: string,
      finish = true,
    ) => {
      const input = main.getByLabel("Valor de " + field, { exact: true });
      if (!(await input.isVisible())) {
        const cell = main.getByRole("button", {
          name: new RegExp("^" + field + ", fila " + row + ":"),
        });
        await cell.scrollIntoViewIfNeeded();
        await cell.press("Enter");
      }
      await expect(input).toHaveAttribute("title", "Fila " + row);
      await input.fill(value);
      if (finish) await input.blur();
    };
    const save = main.getByRole("button", {
      name: "Guardar cambios",
      exact: true,
    });
    const add = main.getByRole("button", { name: "Agregar fila", exact: true });
    const pendingStart = writes.length;
    await edit("Back_Office_BA", 1, "QA batch fila uno");
    await edit("Nota_QA", 2, "QA batch fila dos");
    await add.click();
    await edit("Back_Office_BA", 5, "QA batch fila nueva");
    await edit("Nota_QA", 5, "QA última celda activa", false);
    expect(
      writes.slice(pendingStart),
      "Ninguna escritura antes de Guardar cambios",
    ).toEqual([]);
    await expect(
      main.getByRole("button", { name: "Retirar fila 1", exact: true }),
    ).toBeDisabled();
    const pendingPagination = main.locator(".pagination");
    await expect(pendingPagination).toContainText(
      /Página 1\s*·\s*4 resultados/,
    );
    await expect(pendingPagination).not.toContainText(
      "Actualizando resultados",
    );
    for (const button of await pendingPagination.getByRole("button").all()) {
      await expect(button).toBeDisabled();
    }
    await shot("maestras-buffer-dos-filas-mas-nueva");
    if (info.project.name === "mobile") {
      await pendingPagination.scrollIntoViewIfNeeded();
      await expect(pendingPagination).toBeInViewport({ ratio: 1 });
      await expect(
        main.getByLabel("Valor de Nota_QA", { exact: true }),
      ).toBeFocused();
      await shot("maestras-contador-pendiente-plus-320");
    }
    expect(writes.slice(pendingStart)).toEqual([]);
    const batchPath = "/api/v1" + previewPath + "/rows/batch";
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === batchPath &&
        response.request().method() === "POST",
    );
    await save.click();
    const savedResponse = await saved;
    expect(savedResponse.status()).toBe(200);
    const payload = savedResponse.request().postDataJSON();
    expect(payload.updates).toHaveLength(2);
    expect(payload.creates).toHaveLength(1);
    expect(payload.expected_revision).toBe(preview.revision);
    expect(payload.expected_draft_revision).toBe(preview.draft_revision);
    expect(payload.request_id).toMatch(/^[0-9a-f-]{36}$/i);
    const receipt = await savedResponse.json();
    expect(receipt.revision).toBe(preview.revision + 1);
    expect(writes.slice(pendingStart)).toEqual([batchPath]);
    const after = await get(previewPath + "/rows");
    expect(after.count).toBe(previewRows.count + 1);
    expect(
      after.results.find(
        (row: { id: string }) => row.id === previewRows.results[0].id,
      ).values[key.id],
    ).toBe("QA batch fila uno");
    expect(
      after.results.find(
        (row: { id: string }) => row.id === previewRows.results[1].id,
      ).values[note.id],
    ).toBe("QA batch fila dos");
    const newRow = after.results.find(
      (row: { id: string }) => row.id === payload.creates[0].id,
    );
    expect(newRow.values[key.id]).toBe("QA batch fila nueva");
    expect(newRow.values[note.id]).toBe("QA última celda activa");
    expect((await get(previewPath)).revision).toBe(preview.revision + 1);
    await expect(save).toBeDisabled();
    await expect(
      main.getByRole("group", { name: "Controles de edición", exact: true }),
    ).toContainText("Sin cambios pendientes");
    expect((await get(base + "/drafts/" + draft.id + "/rows")).count).toBe(0);
    expect(
      await get(
        base + "/sources/" + master.source_id + "/rows?page=1&page_size=50",
      ),
    ).toEqual(original);
    for (const width of widths) {
      await page.setViewportSize({ width, height: width <= 800 ? 844 : 900 });
      for (const value of ["light", "dark"]) {
        await theme(value);
        await main
          .getByRole("button", { name: /^Back_Office_BA, fila 1:/ })
          .scrollIntoViewIfNeeded();
        await shot("maestras-batch-guardado-" + width + "-" + value);
      }
    }
    const discardStart = writes.length;
    await edit("Nota_QA", 1, "QA descartar");
    await add.click();
    await edit("Back_Office_BA", 6, "QA fila descartable");
    await main
      .getByRole("link", { name: "Volver a la maestra", exact: true })
      .click();
    const guard = page.getByRole("dialog", {
      name: "Cambios sin guardar",
      exact: true,
    });
    await expect(guard).toBeVisible();
    await guard
      .getByRole("button", { name: "Seguir editando", exact: true })
      .click();
    await expect(main.locator(".master-grid tbody tr")).toHaveCount(6);
    await expect(
      main.getByRole("button", {
        name: "Nota_QA, fila 1: QA descartar",
        exact: true,
      }),
    ).toHaveCount(1);
    await main
      .getByRole("button", { name: "Descartar cambios", exact: true })
      .click();
    await expect(main.locator(".master-grid tbody tr")).toHaveCount(5);
    await expect(save).toBeDisabled();
    expect(
      writes.slice(discardStart),
      "Descartar buffer no escribe ni elimina filas en servidor",
    ).toEqual([]);
    expect(await get(previewPath + "/rows")).toEqual(after);
    await expect(
      main.getByRole("button", {
        name: "Nota_QA, fila 1: " + after.results[0].values[note.id],
        exact: true,
      }),
    ).toHaveCount(1);

    // La UI crea el vacío explícito y recupera filas sin crear un tercer borrador.
    await page.goto(base);
    await main
      .getByRole("button", { name: "Crear manualmente", exact: true })
      .click();
    const creation = page.getByRole("dialog", {
      name: "Crear manualmente",
      exact: true,
    });
    await creation
      .getByLabel("Periodo del borrador", { exact: true })
      .fill(blocked.period);
    const emptyCreated = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/v1" + base + "/drafts" &&
        response.request().method() === "POST",
    );
    await creation
      .getByRole("button", { name: "Crear borrador vacío", exact: true })
      .click();
    const emptyResponse = await emptyCreated;
    expect(emptyResponse.status()).toBe(201);
    const empty = await emptyResponse.json();
    await expect(page).toHaveURL(
      new RegExp(base + "/drafts/" + empty.id + "$"),
    );
    expect((await get(base + "/drafts/" + empty.id + "/rows")).count).toBe(0);
    const recovery = main.getByRole("region", {
      name: "Borrador sin datos",
      exact: true,
    });
    await expect(recovery).toBeVisible();
    await recovery
      .getByRole("combobox", {
        name: "Fuente registrada para este periodo",
        exact: true,
      })
      .selectOption(master.source_id);
    const recovered = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          "/api/v1" + base + "/drafts/" + empty.id + "/imports" &&
        response.request().method() === "POST",
    );
    await recovery
      .getByRole("button", {
        name: "Preparar edición de fuente en este borrador",
        exact: true,
      })
      .click();
    const recoveredResponse = await recovered;
    expect(recoveredResponse.status()).toBe(201);
    const recoveredPreview = await recoveredResponse.json();
    expect(recoveredPreview.source_id).toBe(master.source_id);
    await expect(page).toHaveURL(
      new RegExp(
        base + "/drafts/" + empty.id + "/imports/" + recoveredPreview.id + "$",
      ),
    );
    await expect(main.locator(".master-grid tbody tr")).toHaveCount(4);
    expect(
      writes.filter((path) => path === "/api/v1" + base + "/drafts"),
    ).toHaveLength(2);
    expect(writes.filter((path) => /\/(confirm|publish)$/.test(path))).toEqual(
      [],
    );
    expect((await get(base + "/drafts/" + empty.id + "/rows")).count).toBe(0);
    await main
      .getByRole("button", { name: /^Back_Office_BA, fila 1:/ })
      .scrollIntoViewIfNeeded();
    await shot("maestras-vacio-recuperado-mismo-borrador");
    if (info.project.name === "mobile") {
      const pagination = main.locator(".pagination");
      await pagination.scrollIntoViewIfNeeded();
      await expect(pagination).toBeInViewport({ ratio: 1 });
      await shot("maestras-paginacion-completa-320");
    }
    // El borrador sigue vacío: agregar su primera fila no necesita importar.
    await page.goto(base + "/drafts/" + empty.id);
    await expect(
      main.getByRole("heading", { name: "Borrador sin datos", exact: true }),
    ).toBeVisible();
    const emptyStart = writes.length;
    await add.click();
    await edit("Back_Office_BA", 1, "QA primera fila manual");
    await edit("Nota_QA", 1, "QA primera nota activa", false);
    expect(writes.slice(emptyStart)).toEqual([]);
    await shot("maestras-vacio-primera-fila-local");
    const draftBatchPath =
      "/api/v1" + base + "/drafts/" + empty.id + "/rows/batch";
    const firstSaved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === draftBatchPath &&
        response.request().method() === "POST",
    );
    await save.click();
    const firstResponse = await firstSaved;
    expect(firstResponse.status()).toBe(200);
    const firstPayload = firstResponse.request().postDataJSON();
    expect(firstPayload.updates).toHaveLength(0);
    expect(firstPayload.creates).toHaveLength(1);
    expect(firstPayload.expected_revision).toBe(empty.revision);
    expect(writes.slice(emptyStart)).toEqual([draftBatchPath]);
    const firstRows = await get(base + "/drafts/" + empty.id + "/rows");
    expect(firstRows.count).toBe(1);
    expect(firstRows.results[0].values[key.id]).toBe("QA primera fila manual");
    expect(firstRows.results[0].values[note.id]).toBe("QA primera nota activa");
    expect((await get(base + "/drafts/" + empty.id)).revision).toBe(
      empty.revision + 1,
    );
    await expect(save).toBeDisabled();
    expect(writes.filter((path) => /\/(confirm|publish)$/.test(path))).toEqual(
      [],
    );
    expect(
      await get(
        base + "/sources/" + master.source_id + "/rows?page=1&page_size=50",
      ),
    ).toEqual(original);
    await main
      .getByRole("button", { name: /^Back_Office_BA, fila 1:/ })
      .scrollIntoViewIfNeeded();
    await shot("maestras-primera-fila-guardada");
    await expect(
      main.getByRole("button", { name: "Actualizar lectura", exact: true }),
    ).toHaveCount(0);
    await expect(
      main.getByRole("button", { name: "Buscar filas", exact: true }),
    ).toHaveCount(0);
    for (const label of [
      "Subir Excel o CSV",
      "Descargar plantilla Excel",
      "Exportar Excel",
    ]) {
      await expect(
        main.getByRole("button", { name: label, exact: true }).locator("svg"),
      ).toHaveCount(1);
    }
    for (const width of widths) {
      await page.setViewportSize({ width, height: width <= 800 ? 844 : 900 });
      for (const value of ["light", "dark"]) {
        await theme(value);
        const toolbar = main.locator(".master-toolbar").first();
        await toolbar.scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await shot("maestras-toolbar-normal-" + width + "-" + value);
        await main
          .getByRole("button", { name: "Exportar Excel", exact: true })
          .hover();
        await shot("maestras-toolbar-hover-" + width + "-" + value);
      }
    }
    await page.goto(base + "/drafts/" + empty.id + "/view");
    await expect(main.locator(".master-grid tbody tr")).toHaveCount(1);
    await expect(
      main.getByRole("button", { name: "Guardar cambios", exact: true }),
    ).toHaveCount(0);
    await expect(
      main.getByRole("button", { name: "Agregar fila", exact: true }),
    ).toHaveCount(0);
    await expect(main).toContainText("Consulta de solo lectura");
    await shot("maestras-borrador-ruta-solo-lectura");
  } finally {
    page.off("request", record);
  }
}
