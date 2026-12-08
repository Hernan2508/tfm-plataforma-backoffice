import { expect, type Page, type TestInfo } from "@playwright/test";

export async function legendPositionRecheck(
  page: Page,
  info: TestInfo,
  masterId: string,
) {
  await page.goto(`/masters/${masterId}`);
  const legend = page.getByRole("group", { name: "Leyenda", exact: true });
  const toggle = page.getByRole("button", {
    name: /^Activar tema (claro|oscuro)$/,
  });
  await expect(toggle).toBeVisible();
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      if ((await page.locator("html").getAttribute("data-theme")) !== theme)
        await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await legend.scrollIntoViewIfNeeded();
      for (const [kind, selector] of [
        ["acciones", ".master-legend-action-group"],
        ["estados", ".master-state-legend"],
      ]) {
        const group = legend.locator(selector);
        const trigger = group.getByRole("button", {
          name: `Ayuda de ${kind}`,
          exact: true,
        });
        const geometry = await group.evaluate((element) => {
          const list = element.querySelector("ul")!;
          const help = element.querySelector(".master-legend-help-button")!;
          const a = list.getBoundingClientRect();
          const b = help.getBoundingClientRect();
          return {
            last: element.lastElementChild === help,
            follows: !!(
              list.compareDocumentPosition(help) &
              Node.DOCUMENT_POSITION_FOLLOWING
            ),
            list: { x: a.x, right: a.right, bottom: a.bottom },
            help: { x: b.x, y: b.y, right: b.right },
          };
        });
        console.log(
          `Legend position ${width}-${theme}-${kind}:`,
          JSON.stringify(geometry),
        );
        expect(geometry.last).toBe(true);
        expect(geometry.follows).toBe(true);
        expect(geometry.help.x).toBeGreaterThanOrEqual(0);
        expect(geometry.help.right).toBeLessThanOrEqual(width);
        if (width === 1440)
          expect(geometry.help.x).toBeGreaterThanOrEqual(geometry.list.right);
        else
          expect(
            geometry.help.x >= geometry.list.right ||
              geometry.help.y >= geometry.list.bottom,
          ).toBe(true);
        await trigger.focus();
        await trigger.press("Enter");
        const popup = page.getByRole("dialog", {
          name: `Ayuda de ${kind}`,
          exact: true,
        });
        await expect(popup).toBeInViewport({ ratio: 1 });
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await page.screenshot({
          path: info.outputPath(`leyenda-${width}-${theme}-${kind}.png`),
          animations: "disabled",
        });
        await trigger.press("Escape");
        await expect(popup).not.toBeVisible();
        await expect(trigger).toBeFocused();
      }
      await legend.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath(`leyenda-${width}-${theme}-posicion.png`),
        animations: "disabled",
      });
    }
  }
}

export async function uxVisualRecheck(
  page: Page,
  info: TestInfo,
  master: { id: string; comparison: { before_id: string; after_id: string } },
) {
  for (const theme of ["light", "dark"]) {
    await page.goto(`/masters/${master.id}`);
    const toggle = page.getByRole("button", {
      name: /^Activar tema (claro|oscuro)$/,
    });
    await expect(toggle).toBeVisible();
    if ((await page.locator("html").getAttribute("data-theme")) !== theme)
      await toggle.click();
    const shot = async (name: string) => {
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.screenshot({
        path: info.outputPath(`${name}-${theme}.png`),
        animations: "disabled",
      });
    };
    for (const kind of ["acciones", "estados"]) {
      const trigger = page.getByRole("button", {
        name: `Ayuda de ${kind}`,
        exact: true,
      });
      await trigger.scrollIntoViewIfNeeded();
      if (info.project.name === "mobile") await trigger.tap();
      else {
        await trigger.focus();
        await trigger.press("Enter");
      }
      const help = page.getByRole("dialog", {
        name: `Ayuda de ${kind}`,
        exact: true,
      });
      await expect(help).toBeInViewport({ ratio: 1 });
      await shot(`leyenda-ayuda-${kind}`);
      await trigger.press("Escape");
      await expect(help).not.toBeVisible();
      await expect(trigger).toBeFocused();
    }
    await page
      .getByRole("button", { name: "Comparar versiones", exact: true })
      .click();
    const comparison = page.getByRole("dialog", {
      name: "Comparar versiones",
      exact: true,
    });
    await comparison
      .getByLabel("Antes", { exact: true })
      .selectOption(`version:${master.comparison.before_id}`);
    await comparison
      .getByLabel("Después", { exact: true })
      .selectOption(`draft:${master.comparison.after_id}`);
    if (info.project.name === "desktop") {
      const a = (await comparison
        .getByLabel("Antes", { exact: true })
        .boundingBox())!;
      const b = (await comparison
        .getByLabel("Después", { exact: true })
        .boundingBox())!;
      expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(2);
    }
    await shot("comparador-selectores");
    await comparison
      .getByRole("button", { name: "Comparar documentos", exact: true })
      .click();
    await expect(comparison.locator("tbody tr").first()).toBeVisible();
    await comparison
      .getByLabel("Filas por página de comparación", { exact: true })
      .selectOption("1");
    const pagination = comparison.locator(".pagination");
    await expect(pagination).toContainText("Página 1");
    await pagination.scrollIntoViewIfNeeded();
    const metrics = await pagination.evaluate((element) => {
      const parent = element.getBoundingClientRect();
      return Array.from(element.querySelectorAll("button")).map((button) => {
        const rect = button.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(button);
        return {
          text: button.textContent,
          lines: range.getClientRects().length,
          contained: rect.left >= parent.left && rect.right <= parent.right,
          width: rect.width,
          height: rect.height,
        };
      });
    });
    console.log(`QA pagination ${theme}:`, JSON.stringify(metrics));
    for (const button of metrics) {
      expect(button.lines).toBe(1);
      expect(button.contained).toBe(true);
      expect(button.height).toBeGreaterThanOrEqual(44);
    }
    await shot("comparador-paginacion");
    await comparison
      .getByRole("button", { name: "Cerrar", exact: true })
      .click();

    await page.goto(
      `/masters/${master.id}/drafts/${master.comparison.after_id}`,
    );
    const cell = page.getByRole("button", { name: /^Nota_QA, fila 1:/ });
    await cell.press("Enter");
    const input = page.getByLabel("Valor de Nota_QA", { exact: true });
    await input.fill("QA revisión visual local");
    await input.blur();
    await page
      .getByRole("button", { name: "Ampliar hoja", exact: true })
      .click();
    const sheet = page.locator(".master-sheet.is-expanded");
    const save = sheet.getByRole("button", {
      name: "Guardar cambios",
      exact: true,
    });
    const discard = sheet.getByRole("button", {
      name: "Descartar cambios",
      exact: true,
    });
    const notice = sheet.getByText(/^Los cambios siguen en esta pantalla/);
    await notice.scrollIntoViewIfNeeded();
    const rects = await Promise.all([
      save.boundingBox(),
      discard.boundingBox(),
      notice.boundingBox(),
    ]);
    console.log(`QA controls ${theme}:`, JSON.stringify(rects));
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]!;
        const b = rects[j]!;
        const intersection =
          Math.max(
            0,
            Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
          ) *
          Math.max(
            0,
            Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
          );
        expect(intersection).toBe(0);
      }
    const densityLines = await sheet
      .locator("label")
      .filter({ hasText: "Densidad" })
      .evaluate((label) => {
        const text = Array.from(label.childNodes).find(
          (node) =>
            node.nodeType === Node.TEXT_NODE &&
            node.textContent?.includes("Densidad"),
        )!;
        const range = document.createRange();
        range.selectNodeContents(text);
        return range.getClientRects().length;
      });
    expect(densityLines).toBe(1);
    await shot("hoja-ampliada-controles");
    const lastRowNumber = sheet
      .locator("tbody tr")
      .last()
      .locator("td")
      .first();
    await lastRowNumber.scrollIntoViewIfNeeded();
    await expect(lastRowNumber).toBeInViewport({ ratio: 1 });
    await shot("hoja-ampliada-datos");
    await discard.click();
    await expect(save).toBeDisabled();
    await sheet
      .getByRole("button", { name: "Salir de hoja ampliada", exact: true })
      .press("Escape");
  }
}
