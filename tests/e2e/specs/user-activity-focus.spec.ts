import { test, expect, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { fillSecret } from "../sensitive";

const file = process.env.INC001_FIXTURES;
const fixture =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
test.skip(
  !fixture?.team_profiles || !process.env.INC001_BASE_URL,
  "Requiere cohorte exclusiva y nueva imagen UI",
);

async function login(page: Page, actor: { email: string; password: string }) {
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
}

test("Usuarios responsables cantidad modal visual", async ({ page }, info) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(10_000);
  const person = fixture.profiles.master_owner;
  let writes = 0;
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (
      req.method() !== "GET" &&
      (path.startsWith("/api/v1/users") || path.startsWith("/api/v1/masters"))
    )
      writes++;
  });
  await login(page, fixture.team_profiles.admin);
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
    for (const mode of ["light", "dark"]) {
      const toggle = page.getByRole("button", {
        name: /^Activar tema (claro|oscuro)$/,
      });
      await expect(toggle).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== mode)
        await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
      await page.goto("/users");
      await page
        .getByLabel("Buscar nombre o correo", { exact: true })
        .fill(person.email);
      const loaded = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === "/api/v1/users" &&
          url.searchParams.get("search") === person.email
        );
      });
      await page.getByRole("button", { name: "Buscar", exact: true }).click();
      expect((await loaded).status()).toBe(200);
      const row = page.locator("tbody tr").filter({ hasText: person.email });
      await expect(row).toHaveCount(1);
      const trigger = row.getByRole("button", {
        name: `Consultar maestras a cargo de ${person.display_name}`,
        exact: true,
      });
      await expect(trigger).toHaveText(/\d+\s+(maestra|maestras|conocidas)/);
      const count = parseInt((await trigger.textContent())!, 10);
      expect(count).toBeGreaterThan(0);
      await trigger.scrollIntoViewIfNeeded();
      const button = await trigger.boundingBox();
      expect(button!.height).toBeGreaterThanOrEqual(44);
      expect(button!.width).toBeLessThan(
        await trigger.evaluate((element) => element.closest("td")!.clientWidth),
      );
      await trigger.screenshot({
        path: info.outputPath(`responsable-boton-${width}-${mode}.png`),
        animations: "disabled",
      });
      await trigger.focus();
      await trigger.press("Enter");
      const modal = page.getByRole("dialog", {
        name: `Maestras a cargo de ${person.display_name}`,
        exact: true,
      });
      await expect(
        modal.locator(".account-responsibility-list > li"),
      ).toHaveCount(count);
      await expect(modal).toContainText(
        fixture.operational_masters.matriz_unica.name,
      );
      await expect(modal).toContainText("catálogo consultable");
      const close = modal.getByRole("button", { name: "Cerrar", exact: true });
      await expect(close).toBeInViewport();
      const contained = await modal.evaluate((element) => {
        const outer = element.getBoundingClientRect();
        const body = element.querySelector(".modal-body")!;
        const title = element.querySelector("h2")!;
        const range = document.createRange();
        range.selectNodeContents(title);
        return {
          root: element.scrollWidth <= element.clientWidth,
          body: body.scrollWidth <= body.clientWidth,
          page: document.documentElement.scrollWidth <= innerWidth,
          title: [...range.getClientRects()].every(
            (rect) => rect.left >= outer.left && rect.right <= outer.right,
          ),
        };
      });
      expect(contained).toEqual({
        root: true,
        body: true,
        page: true,
        title: true,
      });
      await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
      await page.screenshot({
        path: info.outputPath(`responsable-modal-${width}-${mode}.png`),
        animations: "disabled",
      });
      await page.keyboard.press("Escape");
      await expect(modal).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
  }
  expect(writes).toBe(0);
});

test("Usuarios tres vistas visual supervisor modal y acciones", async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(10_000);
  const admin = fixture.team_profiles.admin;
  let writes = 0,
    supervisorQueries = 0;
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/team-assignment")) supervisorQueries++;
    if (
      req.method() !== "GET" &&
      (path.startsWith("/api/v1/users") || path === "/api/v1/profile")
    )
      writes++;
  });
  await login(page, admin);
  const capture = async (name: string, mode: string) => {
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
    await page.screenshot({
      path: info.outputPath(`${name}-${mode}.png`),
      animations: "disabled",
    });
  };
  const compactFooter = async (modal: ReturnType<Page["getByRole"]>) => {
    const footerButton = modal.locator(".modal-footer button").first();
    await footerButton.scrollIntoViewIfNeeded();
    await expect(footerButton).toBeInViewport();
    const metrics = await footerButton.evaluate((button) => {
      const box = button.getBoundingClientRect();
      const icon = button.querySelector("svg")!.getBoundingClientRect();
      return {
        width: box.width,
        height: box.height,
        parent: button.parentElement!.clientWidth,
        font: parseFloat(getComputedStyle(button).fontSize),
        iconWidth: icon.width,
        iconHeight: icon.height,
      };
    });
    expect(metrics.height).toBeGreaterThanOrEqual(44);
    expect(metrics.width).toBeLessThan(metrics.parent);
    expect(metrics.font).toBeGreaterThanOrEqual(13);
    expect(metrics.font).toBeLessThanOrEqual(14);
    expect(metrics.iconWidth).toBeGreaterThanOrEqual(16);
    expect(metrics.iconWidth).toBeLessThanOrEqual(18);
    expect(metrics.iconHeight).toBeGreaterThanOrEqual(16);
    expect(metrics.iconHeight).toBeLessThanOrEqual(18);
  };
  for (const width of [1920, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 1080 });
    for (const mode of ["light", "dark"]) {
      const toggle = page.getByRole("button", {
        name: /^Activar tema (claro|oscuro)$/,
      });
      await expect(toggle).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== mode)
        await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
      const before = supervisorQueries;
      await page.goto("/users");
      await page
        .getByLabel("Buscar nombre o correo", { exact: true })
        .fill(`qa-team-${fixture.run_id}`);
      const searched = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === "/api/v1/users" &&
          url.searchParams.get("search") === `qa-team-${fixture.run_id}`
        );
      });
      await page.getByRole("button", { name: "Buscar", exact: true }).click();
      expect((await searched).status()).toBe(200);
      const rowFor = (email: string) =>
        page.locator("tbody tr").filter({ hasText: email });
      await expect(rowFor(fixture.team_profiles.operator.email)).toHaveCount(1);
      expect(supervisorQueries).toBe(before);
      const nestedOnly = process.env.INC001_USER_MODAL_PHASE === "nested";
      if (
        !nestedOnly &&
        !(
          process.env.INC001_USER_MODAL_PHASE === "pending" &&
          width === 1920 &&
          mode === "light"
        )
      ) {
        for (const person of [
          fixture.team_profiles.operator,
          fixture.team_profiles.unassigned,
        ]) {
          const trigger = rowFor(person.email).getByRole("button", {
            name: /^Consultar equipo y supervisor de /,
          });
          const loaded = page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname ===
                `/api/v1/users/${person.id}/team-assignment` &&
              response.request().method() === "GET",
          );
          await trigger.click();
          const response = await loaded;
          expect(response.status()).toBe(200);
          const assignment = await response.json();
          const modal = page.getByRole("dialog", {
            name: `Equipo y supervisor de ${person.display_name}`,
            exact: true,
          });
          await expect(modal).toHaveCount(1);
          await expect(modal).toContainText(person.display_name);
          await expect(modal).toContainText(assignment.area.name);
          if (assignment.current_assignment) {
            const supervisor = assignment.eligible_supervisors.find(
              (item: { id: string }) =>
                item.id === assignment.current_assignment.supervisor_id,
            );
            await expect(modal).toContainText(supervisor.display_name);
            if (assignment.current_assignment.started_at)
              await expect(
                modal.locator(
                  `time[datetime="${assignment.current_assignment.started_at}"]`,
                ),
              ).toBeVisible();
          } else await expect(modal).toContainText("Sin supervisor asignado");
          await expect(modal.getByRole("textbox")).toHaveCount(0);
          await compactFooter(modal);
          await capture(
            `${width}-supervisor-${assignment.current_assignment ? "asignado" : "vacio"}`,
            mode,
          );
          await page.keyboard.press("Escape");
          await expect(modal).toHaveCount(0);
          await expect(trigger).toBeFocused();
          await expect(trigger).toBeVisible();
        }
      }
      const ownActivity = rowFor(admin.email).getByRole("button", {
        name: `Actividad de ${admin.display_name}`,
        exact: true,
      });
      await ownActivity.click();
      const activity = page.getByRole("dialog", {
        name: `Actividad de ${admin.display_name}`,
        exact: true,
      });
      await expect(
        activity.getByRole("table", {
          name: "Registro de actividad",
          exact: true,
        }),
      ).toBeVisible();
      if (!nestedOnly) {
        await expect(
          activity.getByRole("button", { name: "Cerrar", exact: true }),
        ).toBeInViewport();
        expect(
          await activity.evaluate(
            (element) =>
              element.scrollWidth <= element.clientWidth &&
              document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        if (!nestedOnly) await capture(`${width}-actividad-amplia`, mode);
        await compactFooter(activity);
        const activityBounds = await activity.boundingBox();
        process.stdout.write(
          `Actividad ${width}/${mode}: ${activityBounds!.width}x${activityBounds!.height}\n`,
        );
      }
      const detail = activity
        .getByRole("button", { name: /^Ver detalle de / })
        .first();
      await detail.click();
      const nested = page.getByRole("dialog", {
        name: "Detalle de actividad",
        exact: true,
      });
      await expect(nested).toBeVisible();
      await expect(
        nested.locator(".modal-body .activity-detail-actions"),
      ).toHaveCount(0);
      await compactFooter(nested);
      await nested
        .locator(".modal-body")
        .evaluate((element) => element.scrollTo(0, element.scrollHeight));
      const nestedClose = nested
        .locator(".modal-footer")
        .getByRole("button", { name: "Cerrar", exact: true });
      await expect(nestedClose).toBeInViewport();
      await expect(nestedClose.locator("svg")).toHaveCount(1);
      await capture(`${width}-actividad-detalle`, mode);
      if (mode === "light") await nestedClose.click();
      else await page.keyboard.press("Escape");
      await expect(nested).toHaveCount(0);
      await expect(detail).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(activity).toHaveCount(0);
      await expect(ownActivity).toBeFocused();
      if (nestedOnly) continue;
      const target = rowFor(fixture.team_profiles.viewer.email);
      for (const name of [
        /^Ver detalle de /,
        /^Permisos de /,
        /^Eliminar a /,
      ]) {
        const trigger = target.getByRole("button", { name });
        await trigger.click();
        const modal = page.getByRole("dialog");
        await expect(modal).toHaveCount(1);
        await expect(modal).toContainText(
          fixture.team_profiles.viewer.display_name,
        );
        await compactFooter(modal);
        await capture(
          `${width}-usuario-${name.source.includes("Permisos") ? "permisos" : name.source.includes("Eliminar") ? "archivo" : "detalle"}`,
          mode,
        );
        await page.keyboard.press("Escape");
        await expect(modal).toHaveCount(0);
        await expect(trigger).toBeFocused();
      }
    }
  }
  expect(writes).toBe(0);
});

test("Usuarios actividad visual modal contenido", async ({ page }, info) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(10_000);
  const admin = fixture.team_profiles.admin;
  const other = fixture.team_profiles.viewer;
  await login(page, admin);
  if (process.env.INC001_ACTIVITY_PAGER_ONLY === "1") {
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto("/users");
    await page
      .getByLabel("Buscar nombre o correo", { exact: true })
      .fill(other.email);
    const listed = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname === "/api/v1/users" &&
        url.searchParams.get("search") === other.email
      );
    });
    await page.getByRole("button", { name: "Buscar", exact: true }).click();
    expect((await listed).status()).toBe(200);
    await page
      .locator("tbody tr")
      .filter({ hasText: other.email })
      .getByRole("button", {
        name: `Actividad de ${other.display_name}`,
        exact: true,
      })
      .click();
    const modal = page.getByRole("dialog", {
      name: `Actividad de ${other.display_name}`,
      exact: true,
    });
    await expect(
      modal.getByRole("button", { name: "Siguiente", exact: true }),
    ).toBeVisible();
    const metrics = await modal.evaluate((element) => {
      const body = element.querySelector<HTMLElement>(".modal-body")!;
      const pager = body.querySelector<HTMLElement>(".pagination")!;
      const css = getComputedStyle(body);
      const rect = body.getBoundingClientRect();
      const bounds = (node: Element) => {
        const box = node.getBoundingClientRect();
        return { left: box.left, right: box.right, width: box.width };
      };
      const left =
        rect.left +
        parseFloat(css.borderLeftWidth) +
        parseFloat(css.paddingLeft);
      const right =
        rect.left +
        parseFloat(css.borderLeftWidth) +
        body.clientWidth -
        parseFloat(css.paddingRight);
      return {
        window: { width: innerWidth, height: innerHeight },
        modal: bounds(element),
        body: {
          ...bounds(body),
          client: body.clientWidth,
          scroll: body.scrollWidth,
          offset: body.offsetWidth,
          scrollLeft: body.scrollLeft,
          paddingLeft: css.paddingLeft,
          paddingRight: css.paddingRight,
          gutter: css.scrollbarGutter,
          overflowX: css.overflowX,
          content: { left, right, width: right - left },
          reserved:
            body.offsetWidth -
            body.clientWidth -
            parseFloat(css.borderLeftWidth) -
            parseFloat(css.borderRightWidth),
        },
        pager: {
          ...bounds(pager),
          client: pager.clientWidth,
          scroll: pager.scrollWidth,
          gap: getComputedStyle(pager).gap,
          flexWrap: getComputedStyle(pager).flexWrap,
          controls: [...pager.children].map((child) => ({
            ...bounds(child),
            tag: child.tagName,
            exceedsContent: child.getBoundingClientRect().right > right,
          })),
        },
      };
    });
    process.stdout.write(
      `Geometría del paginador: ${JSON.stringify(metrics)}\n`,
    );
    await modal
      .getByRole("button", {
        name: `Cerrar actividad de ${other.display_name}`,
        exact: true,
      })
      .click();
    return;
  }
  const geometryOnly = process.env.INC001_ACTIVITY_GEOMETRY_ONLY === "1";
  for (const width of geometryOnly ? [320] : [1440, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
    for (const mode of geometryOnly || width === 1440
      ? ["light"]
      : ["light", "dark"]) {
      const toggle = page.getByRole("button", {
        name: /^Activar tema (claro|oscuro)$/,
      });
      await expect(toggle).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== mode)
        await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
      await page.goto("/users");
      await page
        .getByLabel("Buscar nombre o correo", { exact: true })
        .fill(`qa-team-${fixture.run_id}`);
      const loaded = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === "/api/v1/users" &&
          url.searchParams.get("search") === `qa-team-${fixture.run_id}`
        );
      });
      await page.getByRole("button", { name: "Buscar", exact: true }).click();
      expect((await loaded).status()).toBe(200);
      const otherRow = page
        .locator("tbody tr")
        .filter({ hasText: other.email });
      await expect(otherRow).toHaveCount(1);
      const buttons = [
        otherRow.getByRole("button", { name: /^Actividad de / }),
        otherRow.getByRole("button", { name: /^Ver detalle de / }),
        otherRow.getByRole("button", { name: /^Eliminar a / }),
      ];
      const sizes = [];
      for (const button of buttons) sizes.push(await button.boundingBox());
      for (const size of sizes) {
        expect(size!.width).toBe(width === 320 ? 44 : 36);
        expect(size!.height).toBe(width === 320 ? 44 : 36);
      }
      for (const person of geometryOnly || width === 1440
        ? [admin]
        : [admin, other]) {
        const trigger = page
          .locator("tbody tr")
          .filter({ hasText: person.email })
          .getByRole("button", {
            name: `Actividad de ${person.display_name}`,
            exact: true,
          });
        await trigger.click();
        const modal = page.getByRole("dialog", {
          name: `Actividad de ${person.display_name}`,
          exact: true,
        });
        await expect(
          modal.getByRole("table", {
            name: "Registro de actividad",
            exact: true,
          }),
        ).toBeVisible();
        const close = modal.getByRole("button", {
          name: `Cerrar actividad de ${person.display_name}`,
          exact: true,
        });
        await expect(close).toBeInViewport();
        await expect(
          modal.getByRole("button", { name: "Cerrar", exact: true }),
        ).toBeInViewport();
        const geometry = await modal.evaluate((element) => {
          const outer = element.getBoundingClientRect();
          const body = element.querySelector(".modal-body")!;
          const bodyRect = body.getBoundingClientRect();
          const bodyCss = getComputedStyle(body);
          const contentLeft = bodyRect.left + parseFloat(bodyCss.paddingLeft);
          const contentRight =
            bodyRect.left + body.clientWidth - parseFloat(bodyCss.paddingRight);
          const pager = body.querySelector(".pagination")!;
          const controls = [...pager.children].map((child) => {
            const box = child.getBoundingClientRect();
            return {
              tag: child.tagName,
              left: box.left,
              right: box.right,
              width: box.width,
            };
          });
          const visibleText = [
            element.querySelector(".modal-header h2")!,
            element.querySelector(".person-activity-description")!,
          ].every((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return [...range.getClientRects()].every(
              (rect) => rect.left >= outer.left && rect.right <= outer.right,
            );
          });
          return {
            text: visibleText,
            root:
              element.scrollWidth <= element.clientWidth &&
              element.scrollLeft === 0,
            body: body.scrollWidth <= body.clientWidth && body.scrollLeft === 0,
            page: document.documentElement.scrollWidth <= innerWidth,
            pager: controls.every(
              (control) =>
                control.left >= contentLeft && control.right <= contentRight,
            ),
            bodyMetrics: {
              client: body.clientWidth,
              scroll: body.scrollWidth,
              left: body.scrollLeft,
              contentLeft,
              contentRight,
              pagerClient: pager.clientWidth,
              pagerScroll: pager.scrollWidth,
              controls,
            },
          };
        });
        process.stdout.write(
          `Geometría final ${width}/${mode}/${person.id === admin.id ? "propia" : "otra"}: ${JSON.stringify(geometry.bodyMetrics)}\n`,
        );
        if (!geometry.body)
          await info.attach(`cuerpo-${width}-${mode}`, {
            body: JSON.stringify(geometry.bodyMetrics),
            contentType: "application/json",
          });
        expect(geometry).toMatchObject({
          text: true,
          root: true,
          page: true,
          pager: true,
        });
        expect
          .soft(geometry.body, `Cuerpo contenido ${width}/${mode}`)
          .toBe(true);
        if (width === 320) {
          await expect(page.locator("html")).toHaveAttribute(
            "data-theme",
            mode,
          );
          await page.screenshot({
            path: info.outputPath(
              `320-${person.id === admin.id ? "propia" : "otra"}-modal-${mode}.png`,
            ),
            animations: "disabled",
          });
        }
        await close.click();
        await expect(modal).toHaveCount(0);
        await expect(trigger).toBeFocused();
      }
    }
  }
});

test("Usuarios actividad focal orden persona aislamiento y acceso", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(10_000);
  let writes = 0;
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (
      req.method() !== "GET" &&
      (path === "/api/v1/profile" || path.startsWith("/api/v1/users"))
    )
      writes++;
  });
  const admin = fixture.team_profiles.admin;
  const other = fixture.team_profiles.viewer;
  await login(page, admin);
  const search = async () => {
    await page.goto("/users");
    await page
      .getByLabel("Buscar nombre o correo", { exact: true })
      .fill(`qa-team-${fixture.run_id}`);
    const loaded = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname === "/api/v1/users" &&
        url.searchParams.get("search") === `qa-team-${fixture.run_id}`
      );
    });
    await page.getByRole("button", { name: "Buscar", exact: true }).click();
    expect((await loaded).status()).toBe(200);
    await expect(
      page.locator("tbody tr").filter({ hasText: other.email }),
    ).toHaveCount(1);
  };
  const shot = async (name: string, mode: string) => {
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
    await page.screenshot({
      path: info.outputPath(`${name}-${mode}.png`),
      animations: "disabled",
    });
  };
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
    for (const mode of ["light", "dark"]) {
      const toggle = page.getByRole("button", {
        name: /^Activar tema (claro|oscuro)$/,
      });
      await expect(toggle).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== mode)
        await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
      await search();
      await expect(
        page.getByRole("list", { name: "Leyenda de acciones", exact: true }),
      ).toContainText("Actividad");
      const ownRow = page.locator("tbody tr").filter({ hasText: admin.email });
      await expect(
        ownRow.getByRole("button", { name: /^Eliminar a / }),
      ).toHaveCount(0);
      const otherRow = page
        .locator("tbody tr")
        .filter({ hasText: other.email });
      const otherActivity = otherRow.getByRole("button", {
        name: `Actividad de ${other.display_name}`,
        exact: true,
      });
      expect(
        await otherActivity.evaluate((button) =>
          button.nextElementSibling?.getAttribute("aria-label"),
        ),
      ).toBe(`Eliminar a ${other.display_name}`);
      await otherActivity.hover();
      await expect(otherActivity).toHaveAttribute(
        "title",
        `Actividad de ${other.display_name}`,
      );
      const size = await otherActivity.boundingBox();
      const expectedSize = width <= 800 ? 44 : 36;
      expect(size!.width).toBe(expectedSize);
      expect(size!.height).toBe(expectedSize);
      for (const sibling of [
        otherRow.getByRole("button", { name: /^Ver detalle de / }),
        otherRow.getByRole("button", { name: /^Eliminar a / }),
      ]) {
        const siblingSize = await sibling.boundingBox();
        expect(size!.width).toBe(siblingSize!.width);
        expect(size!.height).toBe(siblingSize!.height);
      }
      expect(
        await otherActivity.evaluate(
          (button) => getComputedStyle(button).color,
        ),
      ).toBe("rgb(255, 255, 255)");
      await shot(`${width}-acciones-actividad`, mode);
      const seen = new Map<string, string[]>();
      for (const person of [admin, other]) {
        const row = page.locator("tbody tr").filter({ hasText: person.email });
        const trigger = row.getByRole("button", {
          name: `Actividad de ${person.display_name}`,
          exact: true,
        });
        const activityResponse = (pageNumber?: string) =>
          page.waitForResponse((response) => {
            const url = new URL(response.url());
            return (
              url.pathname === "/api/v1/access-events" &&
              url.searchParams.get("user_id") === person.id &&
              (!pageNumber || url.searchParams.get("page") === pageNumber)
            );
          });
        const loaded = activityResponse();
        await trigger.click();
        const response = await loaded;
        expect(response.status()).toBe(200);
        const url = new URL(response.url());
        expect(url.searchParams.has("scope_id")).toBe(false);
        expect(
          Date.parse(url.searchParams.get("until")!) -
            Date.parse(url.searchParams.get("since")!),
        ).toBe(7 * 86_400_000);
        const result = await response.json();
        for (const event of result.results)
          expect(
            event.actor_id === person.id || event.account_id === person.id,
          ).toBe(true);
        if (person.id === admin.id) expect(result.count).toBeGreaterThan(0);
        seen.set(
          person.id,
          result.results
            .filter(
              (event: { actor_id: string; account_id: string }) =>
                person.id !== admin.id ||
                (event.actor_id === admin.id && event.account_id === admin.id),
            )
            .map((event: { id: string }) => event.id),
        );
        const modal = page.getByRole("dialog", {
          name: `Actividad de ${person.display_name}`,
          exact: true,
        });
        await expect(modal).toContainText(person.display_name);
        await expect(modal).toContainText(/Lima/);
        await expect(modal.getByRole("textbox")).toHaveCount(0);
        await expect(modal.locator("tbody tr")).toHaveCount(
          result.results.length,
        );
        if (result.results.length) {
          await expect(
            modal.locator('td[data-label="Fecha"]').first(),
          ).toHaveText(
            new Date(result.results[0].occurred_at).toLocaleString("es-PE", {
              timeZone: "America/Lima",
            }),
          );
          if (result.results[0].actor_display_name)
            await expect(
              modal.locator('td[data-label="Actor"]').first(),
            ).toContainText(result.results[0].actor_display_name);
        } else
          await expect(modal).toContainText("No hay actividad de esta persona");
        await shot(
          `${width}-${person.id === admin.id ? "propia" : "otra"}-actividad`,
          mode,
        );
        if (result.next) {
          const next = activityResponse("2");
          await modal
            .getByRole("button", { name: "Siguiente", exact: true })
            .click();
          const nextResponse = await next;
          expect(nextResponse.status()).toBe(200);
          for (const event of (await nextResponse.json()).results)
            expect(
              event.actor_id === person.id || event.account_id === person.id,
            ).toBe(true);
        } else
          await expect(
            modal.getByRole("button", { name: "Siguiente", exact: true }),
          ).toBeDisabled();
        await page.keyboard.press("Escape");
        await expect(modal).toHaveCount(0);
        await expect(trigger).toBeFocused();
      }
      expect(
        seen.get(admin.id)!.filter((id) => seen.get(other.id)!.includes(id)),
      ).toEqual([]);
    }
  }
  const loggedOut = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/auth/logout" &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: /^Menú de / }).click();
  await page
    .getByRole("dialog", { name: "Mi cuenta", exact: true })
    .getByRole("button", { name: "Cerrar sesión", exact: true })
    .click();
  expect((await loggedOut).status()).toBe(204);
  await expect(
    page.getByRole("button", { name: "Entrar", exact: true }),
  ).toBeVisible();
  await login(page, fixture.team_profiles.supervisor);
  await search();
  await expect(
    page.locator("tbody").getByRole("button", { name: /^Actividad de / }),
  ).toHaveCount(0);
  expect(writes).toBe(0);
});
