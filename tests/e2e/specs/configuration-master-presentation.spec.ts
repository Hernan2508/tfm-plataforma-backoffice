import { test, expect, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { fillSecret } from "../sensitive";

const file = process.env.INC001_FIXTURES;
const fixture =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
test.skip(
  !fixture?.operational_masters || !process.env.INC001_BASE_URL,
  "Requiere cohorte sintética propia e imagen congelada",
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

async function logout(page: Page) {
  const response = page.waitForResponse(
    (result) =>
      new URL(result.url()).pathname === "/api/v1/auth/logout" &&
      result.request().method() === "POST",
  );
  await page.getByRole("button", { name: /^Menú de / }).click();
  await page
    .getByRole("dialog", { name: "Mi cuenta", exact: true })
    .getByRole("button", { name: "Cerrar sesión", exact: true })
    .click();
  expect((await response).status()).toBe(204);
  await expect(
    page.getByRole("button", { name: "Entrar", exact: true }),
  ).toBeVisible();
}

async function read(page: Page, path: string) {
  const response = await page.request.get(`/api/v1${path}`);
  expect(response.status()).toBe(200);
  return response.json();
}

async function theme(page: Page, value: string) {
  const toggle = page.getByRole("button", {
    name: /^Activar tema (claro|oscuro)$/,
  });
  await expect(toggle).toBeVisible();
  if ((await page.locator("html").getAttribute("data-theme")) !== value)
    await toggle.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", value);
}

test("Presentacion focal rutas permisos filtros actividad documentos", async ({
  page,
}, info) => {
  test.setTimeout(150_000);
  page.setDefaultTimeout(10_000);
  let writes = 0;
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (
      req.method() !== "GET" &&
      (path === "/api/v1/profile" || path.startsWith("/api/v1/masters/"))
    )
      writes++;
  });
  const shot = async (name: string, mode: string) => {
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
    await page.screenshot({
      path: info.outputPath(`${name}-${mode}.png`),
      animations: "disabled",
    });
  };
  const breadcrumbs = async () => {
    const nav = page.getByRole("navigation", {
      name: /^Ruta de (navegación|Maestras)$/,
    });
    await expect(nav).toBeVisible();
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
    expect(
      await nav.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
  };
  const mu = fixture.operational_masters.matriz_unica;
  const mobileDetails =
    process.env.INC001_PRESENTATION_MASTER_PHASE === "mobile-details";
  const mastersOnly =
    mobileDetails || process.env.INC001_PRESENTATION_MASTER_PHASE === "masters";
  if (!mastersOnly) {
    await login(page, fixture.team_profiles.admin);
    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
      for (const mode of ["light", "dark"]) {
        await theme(page, mode);
        await page.goto("/profile");
        await expect(page.locator(".profile-details")).toBeVisible();
        await breadcrumbs();
        const gap = await page
          .locator(".profile-page")
          .evaluate(
            (element) =>
              element.querySelector(".profile-details")!.getBoundingClientRect()
                .top -
              element.querySelector(".page-heading")!.getBoundingClientRect()
                .bottom,
          );
        expect(gap).toBeGreaterThanOrEqual(0);
        expect(gap).toBeLessThanOrEqual(56);
        await shot(`${width}-perfil-gap`, mode);
        await page.goto("/permissions");
        await breadcrumbs();
        const roles = page.getByRole("list", {
          name: "Mis áreas y roles",
          exact: true,
        });
        await expect(roles).toContainText("Administrador");
        await expect(roles.getByRole("listitem")).toHaveCount(1);
        expect(
          await roles.evaluate(
            (element) => element.scrollWidth <= element.clientWidth,
          ),
        ).toBe(true);
        await shot(`${width}-permisos-chips`, mode);
        await page.goto("/audit");
        await breadcrumbs();
        const filters = page
          .locator(".presentation-filters")
          .filter({ hasText: "Filtros de actividad" });
        await expect(filters.locator("summary")).toHaveCount(1);
        expect(
          await filters
            .getByRole("heading", {
              name: /Filtrar actividad|Filtros de actividad/,
            })
            .count(),
        ).toBeLessThanOrEqual(1);
        await expect(
          page.getByRole("button", { name: "Aplicar filtros", exact: true }),
        ).toBeVisible();
        await shot(`${width}-actividad-filtros`, mode);
      }
    }
    expect((await read(page, `/masters/${mu.id}`)).can_view_activity).toBe(
      true,
    );
    await page.goto(`/masters/${mu.id}`);
    await expect(
      page.getByRole("button", { name: /^Actividad/ }).first(),
    ).toBeVisible();
    await logout(page);
  }

  await login(page, fixture.profiles.master_owner);
  for (const width of mobileDetails ? [320] : [1440, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
    for (const mode of ["light", "dark"]) {
      await theme(page, mode);
      for (const kind of ["matriz_unica", "backs_agrupados"]) {
        if (
          mastersOnly &&
          width === 1440 &&
          mode === "light" &&
          kind === "matriz_unica"
        )
          continue;
        const master = fixture.operational_masters[kind];
        const detail = await read(page, `/masters/${master.id}`);
        expect(detail.can_view_activity).toBe(true);
        const periods = await read(page, `/masters/${master.id}/periods`);
        const entries = periods.results.flatMap(
          (year: {
            periods: Array<{
              sources: Array<Record<string, any>>;
              drafts: Array<Record<string, any>>;
              versions: Array<Record<string, any>>;
            }>;
          }) => year.periods,
        );
        const source = entries
          .flatMap(
            (period: { sources: Array<Record<string, any>> }) => period.sources,
          )
          .find((item: { id: string }) => item.id === master.source_id);
        expect(source).toBeTruthy();
        await page.goto(`/masters/${master.id}`);
        await breadcrumbs();
        await expect(page.locator(".master-activity-list")).toHaveCount(0);
        const targets: Array<{
          kind: string;
          name: string;
          author: string;
          date: string;
          changedAt?: string;
        }> = [
          {
            kind: "source",
            name: source.name,
            author: source.registered_by?.display_name,
            date: source.registered_at,
          },
        ];
        if (kind === "backs_agrupados") {
          const draft = entries
            .flatMap(
              (period: { drafts: Array<Record<string, any>> }) => period.drafts,
            )
            .find(
              (item: { id: string }) => item.id === master.comparison.after_id,
            );
          const version = entries
            .flatMap(
              (period: { versions: Array<Record<string, any>> }) =>
                period.versions,
            )
            .find(
              (item: { id: string }) => item.id === master.comparison.before_id,
            );
          expect(draft.updated_by).toBeNull();
          targets.push({
            kind: "draft",
            name: `${master.name} · Borrador · revisión ${draft.revision}`,
            author: draft.created_by.display_name,
            date: draft.created_at,
            changedAt: draft.updated_at,
          });
          targets.push({
            kind: "version",
            name: `${master.name} · Versión ${version.version_number}`,
            author: version.published_by.display_name,
            date: version.published_at,
          });
        }
        for (const target of targets) {
          if (
            mastersOnly &&
            width === 1440 &&
            mode === "light" &&
            target.kind === "source"
          )
            continue;
          const row = page.locator(".master-versions tbody tr").filter({
            has: page.getByRole("cell", { name: target.name, exact: true }),
          });
          await expect(row).toHaveCount(1);
          const trigger = row.getByRole("button", { name: /^Actividad/ });
          await trigger.click();
          const modal = page.getByRole("dialog", {
            name: "Actividad del archivo",
            exact: true,
          });
          await expect(modal).toHaveCount(1);
          await expect(modal).toContainText(target.name);
          await expect(modal).toContainText(target.author);
          await expect(
            modal
              .getByText(
                new Date(target.date).toLocaleString("es-PE", {
                  timeZone: "America/Lima",
                }),
                { exact: true },
              )
              .first(),
          ).toBeVisible();
          await expect(modal.getByRole("textbox")).toHaveCount(0);
          await expect(modal.locator(".master-activity-list")).toHaveCount(0);
          await expect(modal.locator(".master-file-history")).toHaveCount(
            target.kind === "draft" ? 2 : 1,
          );
          if (target.kind === "draft") {
            await expect(
              modal
                .locator(".master-file-metadata > div")
                .filter({
                  has: page.getByText("Fecha de modificación", { exact: true }),
                })
                .locator("dd"),
            ).toHaveText(
              target.changedAt
                ? new Date(target.changedAt).toLocaleString("es-PE", {
                    timeZone: "America/Lima",
                  })
                : "No registrado",
            );
            await expect(
              modal
                .locator(".master-file-metadata > div")
                .filter({
                  has: page.getByText("Modificado por", { exact: true }),
                })
                .locator("dd"),
            ).toHaveText("No registrado");
          }
          if (target.kind === "version")
            await expect(modal).toContainText(/publicad|solo lectura/i);
          await shot(`${width}-${kind}-${target.kind}-actividad`, mode);
          if (width === 320) {
            await modal
              .locator(".master-file-history")
              .last()
              .scrollIntoViewIfNeeded();
            await expect(
              modal.getByRole("button", { name: "Cerrar", exact: true }),
            ).toBeInViewport();
            await shot(
              `${width}-${kind}-${target.kind}-actividad-historial`,
              mode,
            );
          }
          await page.keyboard.press("Escape");
          await expect(modal).toHaveCount(0);
          await expect(trigger).toBeFocused();
        }
        if (mobileDetails) continue;
        const compare = page.getByRole("button", {
          name: "Comparar versiones",
          exact: true,
        });
        if (kind === "matriz_unica") await expect(compare).toHaveCount(0);
        else {
          await expect(compare).toBeVisible();
          await expect(page.locator(".master-comparison-entry")).toContainText(
            "Las fuentes originales no se comparan.",
          );
          if (width === 1440 && mode === "light") {
            await compare.click();
            const modal = page.getByRole("dialog", {
              name: "Comparar versiones",
              exact: true,
            });
            await modal
              .getByLabel("Antes", { exact: true })
              .selectOption(`version:${master.comparison.before_id}`);
            await modal
              .getByLabel("Después", { exact: true })
              .selectOption(`draft:${master.comparison.after_id}`);
            const compared = page.waitForResponse(
              (result) =>
                new URL(result.url()).pathname ===
                `/api/v1/masters/${master.id}/comparison`,
            );
            await modal
              .getByRole("button", { name: "Comparar documentos", exact: true })
              .click();
            const response = await compared;
            expect(response.status()).toBe(200);
            expect((await response.json()).summary).toEqual({
              added: 1,
              modified: 1,
              removed: 1,
              unchanged: 1,
            });
            await expect(
              modal.locator(".master-comparison-table"),
            ).toContainText("después sintético");
            await shot("1440-comparacion-minima", mode);
            await page.keyboard.press("Escape");
          }
        }
      }
    }
  }
  await logout(page);
  if (!mobileDetails) {
    for (const actor of [
      fixture.profiles.master_reader,
      fixture.team_profiles.operator,
    ]) {
      await login(page, actor);
      expect((await read(page, `/masters/${mu.id}`)).can_view_activity).toBe(
        false,
      );
      await page.goto(`/masters/${mu.id}`);
      await expect(
        page.locator(".master-versions tbody tr").first(),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: /^Actividad/ }),
      ).toHaveCount(0);
      await logout(page);
    }
  }
  expect(writes).toBe(0);
});
