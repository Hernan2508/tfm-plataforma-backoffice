import { expect, type Page, type TestInfo } from "@playwright/test";

export async function responsibilityPickerFocus(
  page: Page,
  info: TestInfo,
  master: { id: string; name: string },
  candidateName: string,
) {
  const path = `/api/v1/masters/${master.id}/responsibilities/candidates`;
  // Reduce only this synthetic UI request's page size; all results come from the real server.
  await page.route(
    (url) => url.pathname === path,
    (route) => {
      const url = new URL(route.request().url());
      url.searchParams.set("page_size", "2");
      return route.continue({ url: url.toString() });
    },
  );
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      /\/api\/v1\/masters/.test(request.url()) &&
      ["POST", "PATCH", "PUT", "DELETE"].includes(request.method())
    )
      writes.push(request.method());
  });
  const response = (q: string, number = "1") =>
    page.waitForResponse((result) => {
      const url = new URL(result.url());
      return (
        url.pathname === path &&
        (url.searchParams.get("q") ?? "") === q &&
        url.searchParams.get("page") === number
      );
    });
  const roles: Record<string, string> = {
    viewer: "Visor",
    operator: "Operador",
    supervisor: "Supervisor",
    administrator: "Administrador",
    null: "Sin rol asignado",
  };
  const contained = async (selector: string) => {
    const box = (await page.locator(selector).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  };
  for (const theme of ["light", "dark"]) {
    await page.emulateMedia({
      reducedMotion: theme === "dark" ? "reduce" : "no-preference",
    });
    await page.goto(`/masters/${master.id}`);
    const toggle = page.getByRole("button", {
      name: /^Activar tema (claro|oscuro)$/,
    });
    await expect(toggle).toBeVisible();
    if ((await page.locator("html").getAttribute("data-theme")) !== theme)
      await toggle.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const shot = async (name: string) => {
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      console.log(`QA screenshot ${name}: html[data-theme]=${theme}`);
      await page.screenshot({
        path: info.outputPath(`${name}.png`),
        animations: "disabled",
      });
    };
    const legends = page.locator(
      ".master-versions .table-action-legend, .master-state-legend",
    );
    await expect(legends).toHaveCount(2);
    const boxes = await legends.evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      }),
    );
    if (page.viewportSize()!.width > 800)
      expect(Math.abs(boxes[0].y - boxes[1].y)).toBeLessThanOrEqual(2);
    else
      expect(boxes[1].y).toBeGreaterThanOrEqual(boxes[0].y + boxes[0].height);
    await legends.first().scrollIntoViewIfNeeded();
    const help = page.locator(".master-version-legend-help summary");
    await help.click();
    await expect(page.locator(".master-version-legend-help dl")).toBeVisible();
    await shot(`responsables-leyendas-${theme}`);
    await help.click();
    const manage = page.getByRole("button", {
      name: "Gestionar responsables",
      exact: true,
    });
    await manage.click();
    const parent = page.getByRole("dialog", {
      name: `Responsables de ${master.name}`,
      exact: true,
    });
    await expect(
      parent.getByRole("heading", {
        name: "Responsabilidad y permisos",
        exact: true,
      }),
    ).toBeVisible();
    await expect(parent.locator("tbody tr").first()).toBeVisible();
    await contained(".master-responsibilities-modal");
    await shot(`responsables-tabla-${theme}`);
    const add = parent.getByRole("button", {
      name: "Agregar responsable",
      exact: true,
    });
    const initial = response("");
    await add.click();
    const operation = page.getByRole("dialog", {
      name: "Agregar responsable",
      exact: true,
    });
    const combo = operation.getByRole("combobox", {
      name: "Persona a designar",
      exact: true,
    });
    await combo.click();
    const initialResponse = await initial;
    expect(initialResponse.status()).toBe(200);
    const people = await initialResponse.json();
    for (const person of people.results) {
      expect(Object.hasOwn(person, "role")).toBe(true);
      expect([
        "viewer",
        "operator",
        "supervisor",
        "administrator",
        null,
      ]).toContain(person.role);
      await expect(
        operation.getByRole("option", {
          name: `${person.display_name} · ${roles[String(person.role)]}`,
          exact: true,
        }),
      ).toBeVisible();
    }
    await contained(".master-responsibility-operation");
    await contained(".master-person-dropdown");
    await expect(
      operation.getByRole("option").first().locator(".avatar"),
    ).toBeVisible();
    await shot(`responsables-lista-inicial-${theme}`);
    expect(
      people.next,
      "Cohorte existente suficiente para dos páginas de dos personas",
    ).toBeTruthy();
    const next = response("", "2");
    await combo.press("PageDown");
    expect((await next).status()).toBe(200);
    await expect(operation.locator(".master-person-pagination")).toContainText(
      "Página 2",
    );
    const previous = response("");
    await combo.press("PageUp");
    expect((await previous).status()).toBe(200);
    const search = response(candidateName);
    await combo.fill(candidateName);
    const foundResponse = await search;
    expect(foundResponse.status()).toBe(200);
    const found = await foundResponse.json();
    const person = found.results.find(
      (item: { display_name: string }) => item.display_name === candidateName,
    );
    expect(person).toBeTruthy();
    await operation
      .getByRole("option", {
        name: `${person.display_name} · ${roles[String(person.role)]}`,
        exact: true,
      })
      .click();
    await expect(combo).toHaveValue(
      `${person.display_name} · ${roles[String(person.role)]}`,
    );
    const summary = operation.getByRole("region", {
      name: "Resumen de la operación",
      exact: true,
    });
    await expect(summary).toContainText(master.name);
    await expect(summary).toContainText(
      `${person.display_name} · ${roles[String(person.role)]}`,
    );
    await summary.scrollIntoViewIfNeeded();
    const footer = operation.locator(".modal-footer");
    await expect(footer).toBeInViewport({ ratio: 1 });
    const footerBefore = (await footer.boundingBox())!;
    await operation.locator(".modal-body").evaluate((element) => {
      element.scrollTop = 0;
    });
    expect(
      Math.abs((await footer.boundingBox())!.y - footerBefore.y),
    ).toBeLessThanOrEqual(1);
    await summary.scrollIntoViewIfNeeded();
    if (theme === "dark") {
      const motion = await operation.evaluate((element) => ({
        animation: getComputedStyle(element).animationName,
        duration: getComputedStyle(
          element.querySelector(".master-operation-cancel")!,
        ).transitionDuration,
      }));
      console.log("QA reduced-motion:", JSON.stringify(motion));
      expect(motion.animation).toBe("none");
      expect(
        motion.duration.split(",").every((value) => parseFloat(value) === 0),
      ).toBe(true);
    }
    await expect(
      operation.getByRole("button", {
        name: "Confirmar nuevo responsable",
        exact: true,
      }),
    ).toBeEnabled();
    const cancel = operation.getByRole("button", {
      name: "Cancelar operación",
      exact: true,
    });
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await expect(
      operation.getByRole("button", {
        name: "Confirmar nuevo responsable",
        exact: true,
      }),
    ).toBeInViewport({ ratio: 1 });
    expect(
      await cancel.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      ),
    ).not.toBe("rgba(0, 0, 0, 0)");
    await shot(`responsables-seleccion-${theme}`);
    await cancel.click();
    await expect(operation).not.toBeVisible();
    await expect(add).toBeFocused();
    const reopened = response("");
    await add.click();
    await combo.click();
    await reopened;
    await combo.press("Escape");
    await expect(
      operation.locator(".master-person-dropdown"),
    ).not.toBeVisible();
    await expect(operation).toBeVisible();
    await combo.press("Escape");
    await expect(operation).not.toBeVisible();
    await expect(add).toBeFocused();
    await parent.getByRole("button", { name: "Cerrar", exact: true }).click();
    await expect(manage).toBeFocused();
  }
  expect(writes).toEqual([]);
}
