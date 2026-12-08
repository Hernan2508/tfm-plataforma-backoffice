import { test, expect, request, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { fillSecret } from "../sensitive";
const file = process.env.INC001_FIXTURES;
const fixture =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
test.skip(
  !fixture?.team_profiles || !process.env.INC001_BASE_URL,
  "Requiere cohorte propia y entrega86 estable",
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

test("Seguridad propia reconocimiento sesiones activas y cierres", async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(10_000);
  const actor = fixture.team_profiles.operator;
  const contexts = [];
  try {
    const sessions: Array<{ id: string }> = [];
    // Missing UA exercises a real nullable DTO; this is not a pre-migration session.
    for (const userAgent of [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
      "",
    ]) {
      const context = await request.newContext({
        baseURL: process.env.INC001_BASE_URL,
        userAgent,
      });
      contexts.push(context);
      const csrf = await (await context.get("/api/v1/auth/csrf")).json();
      const response = await context.post("/api/v1/auth/login", {
        data: { email: actor.email, password: actor.password },
        headers: { "X-CSRFToken": csrf.csrf_token },
      });
      expect(response.status()).toBe(200);
      const list = await (await context.get("/api/v1/auth/sessions")).json();
      sessions.push(
        list.results.find((item: { is_current: boolean }) => item.is_current),
      );
    }
    expect(sessions[0]).toMatchObject({
      browser_family: "chrome",
      os_family: "windows",
      device_type: "desktop",
      ip_address: null,
      approximate_location: null,
    });
    expect(sessions[1]).toMatchObject({
      browser_family: null,
      os_family: null,
      device_type: null,
      ip_address: null,
      approximate_location: null,
    });
    await login(page, actor);
    const ownResponse = await page.request.get("/api/v1/auth/sessions");
    expect(ownResponse.status()).toBe(200);
    const own = await ownResponse.json();
    expect(own.count).toBe(3);
    expect(own.results[0].is_current).toBe(true);
    const currentId = own.results[0].id;
    const current = () =>
      page.locator(".own-session-list > li").filter({ hasText: "Esta sesión" });
    const nullable = () =>
      page
        .locator(".own-session-list > li")
        .filter({ hasText: "Navegador no disponible" });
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
        await page.goto("/security");
        await expect(page.locator(".own-session-list > li")).toHaveCount(3);
        await expect(
          page.locator(".own-security-history > li").first(),
        ).toBeVisible();
        await expect(nullable()).toHaveCount(1);
        await expect(nullable()).toContainText("Sistema no disponible");
        await expect(nullable()).toContainText(
          "Tipo de dispositivo no disponible",
        );
        await expect(nullable()).toContainText("No disponible");
        if (width === 1440 && mode === "light") {
          await current()
            .getByRole("button", { name: /^Editar alias de / })
            .click();
          await current()
            .getByLabel("Alias de esta sesión (opcional)", { exact: true })
            .fill("QA sesión propia");
          const saved = page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname ===
                `/api/v1/auth/sessions/${currentId}` &&
              response.request().method() === "PATCH",
          );
          await current()
            .getByRole("button", { name: "Guardar alias", exact: true })
            .click();
          const response = await saved;
          expect(response.status()).toBe(200);
          expect(response.request().postDataJSON()).toEqual({
            alias: "QA sesión propia",
            expected_alias: own.results[0].alias,
          });
          expect((await response.json()).started_at).toBe(
            own.results[0].started_at,
          );
        }
        await expect(current()).toContainText("QA sesión propia");
        for (const [name, row] of [
          ["actual", current()],
          ["metadata-null", nullable()],
        ] as const) {
          await row.scrollIntoViewIfNeeded();
          expect(
            await row.evaluate(
              (element) => element.scrollWidth <= element.clientWidth,
            ),
          ).toBe(true);
          await expect(page.locator("html")).toHaveAttribute(
            "data-theme",
            mode,
          );
          await page.screenshot({
            path: info.outputPath(`${width}-seguridad-${name}-${mode}.png`),
            animations: "disabled",
          });
        }
        await expect(page.locator(".own-security-history-panel")).toHaveCount(
          1,
        );
        const historyPanel = page.locator(".own-security-history-panel");
        await historyPanel
          .getByRole("heading", {
            name: "Mi historial de seguridad",
            exact: true,
          })
          .scrollIntoViewIfNeeded();
        await page.screenshot({
          path: info.outputPath(`${width}-seguridad-historial-${mode}.png`),
          animations: "disabled",
        });
        if (
          (await historyPanel.boundingBox())!.height >
          page.viewportSize()!.height - 140
        ) {
          await historyPanel
            .locator(".own-security-history > li")
            .last()
            .scrollIntoViewIfNeeded();
          await page.screenshot({
            path: info.outputPath(
              `${width}-seguridad-historial-final-${mode}.png`,
            ),
            animations: "disabled",
          });
        }
      }
    }
    const closeSelected = async (row: ReturnType<typeof current>) => {
      await row.getByRole("checkbox").check();
      const trigger = page.getByRole("button", {
        name: "Revisar cierre de sesiones",
        exact: true,
      });
      await trigger.click();
      const modal = page.getByRole("dialog", {
        name: "Revisar cierre de sesiones propias",
        exact: true,
      });
      const confirm = modal.getByRole("button", {
        name: "Confirmar cierre seleccionado",
        exact: true,
      });
      await expect(confirm).toBeDisabled();
      await modal
        .getByRole("checkbox", { name: /^Confirmo el cierre/ })
        .check();
      const closed = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            "/api/v1/auth/sessions/revoke-selected" &&
          response.request().method() === "POST",
      );
      await confirm.click();
      expect((await closed).status()).toBe(200);
      await expect(modal).toHaveCount(0);
      return trigger;
    };
    const review = await closeSelected(nullable());
    await expect(nullable()).toHaveCount(0);
    await expect(page.locator(".own-session-list > li")).toHaveCount(2);
    if (await review.isEnabled()) await expect(review).toBeFocused();
    else
      await expect(
        page.getByRole("heading", { name: "Seguridad", exact: true }),
      ).toBeFocused();
    expect((await contexts[1].get("/api/v1/auth/me")).status()).toBe(403);
    const active = await (
      await page.request.get("/api/v1/auth/sessions")
    ).json();
    expect(active.count).toBe(2);
    expect(
      active.results.some((item: { id: string }) => item.id === sessions[1].id),
    ).toBe(false);
    const history = await (
      await page.request.get("/api/v1/auth/security-events")
    ).json();
    expect(
      history.results.some(
        (event: { action: string }) =>
          event.action === "sessions.revoke_selected",
      ),
    ).toBe(true);
    await closeSelected(current());
    await expect(
      page.getByRole("button", { name: "Entrar", exact: true }),
    ).toBeVisible();
    expect((await page.request.get("/api/v1/auth/me")).status()).toBe(403);
    expect((await contexts[0].get("/api/v1/auth/me")).status()).toBe(200);
  } finally {
    for (const context of contexts) await context.dispose();
  }
});

test("Seguridad historial visual titulo legible", async ({ page }, info) => {
  test.setTimeout(45_000);
  page.setDefaultTimeout(10_000);
  await login(page, fixture.team_profiles.operator);
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
    for (const mode of width === 320 ? ["light", "dark"] : ["light"]) {
      const toggle = page.getByRole("button", {
        name: /^Activar tema (claro|oscuro)$/,
      });
      await expect(toggle).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== mode)
        await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
      await page.goto("/security");
      const history = page.locator(".own-security-history-panel");
      const event = history.locator(".own-security-history > li").first();
      await expect(event.locator("strong")).toHaveText("Inicio de sesión");
      await page.evaluate(() => document.fonts.ready);
      await history.scrollIntoViewIfNeeded();
      const geometry = await event.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const title = element.querySelector(
          ".security-history-heading strong",
        )!;
        const node = title.firstChild!;
        const words = [...(node.textContent ?? "").matchAll(/\S+/g)].map(
          (match) => {
            const range = document.createRange();
            range.setStart(node, match.index!);
            range.setEnd(node, match.index! + match[0].length);
            const rects = [...range.getClientRects()];
            return {
              word: match[0],
              lines: rects.length,
              contained: rects.every(
                (rect) => rect.left >= box.left && rect.right <= box.right,
              ),
            };
          },
        );
        return { overflow: element.scrollWidth > element.clientWidth, words };
      });
      expect(geometry.overflow).toBe(false);
      for (const word of geometry.words) {
        expect(word.lines, `Palabra completa: ${word.word}`).toBe(1);
        expect(word.contained).toBe(true);
      }
      expect(
        await history.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
      await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
      await history.screenshot({
        path: info.outputPath(`historial-${width}-${mode}.png`),
        animations: "disabled",
      });
    }
  }
});

test("Configuracion focal perfil sesiones comparacion lote y actividad", async ({
  page,
}, info) => {
  test.setTimeout(150_000);
  page.setDefaultTimeout(10_000);
  if (info.project.name === "mobile")
    await page.setViewportSize({ width: 320, height: 844 });
  const own = { ...fixture.team_profiles.operator },
    admin = fixture.team_profiles.admin,
    viewer = fixture.team_profiles.viewer;
  // Only extra sessions of the same synthetic account; no shared accounts or counters altered.
  const extra = [];
  for (let index = 0; index < 2; index++) {
    const context = await request.newContext({
      baseURL: process.env.INC001_BASE_URL,
    });
    const csrf = await (await context.get("/api/v1/auth/csrf")).json();
    const loggedIn = await context.post("/api/v1/auth/login", {
      data: { email: own.email, password: own.password },
      headers: { "X-CSRFToken": csrf.csrf_token },
    });
    expect(loggedIn.status()).toBe(200);
    extra.push(context);
  }
  try {
    const shot = async (name: string, selector?: string) => {
      if (selector)
        await page.locator(selector).first().scrollIntoViewIfNeeded();
      const theme = await page.locator("html").getAttribute("data-theme");
      expect(["light", "dark"]).toContain(theme);
      await page.screenshot({
        path: info.outputPath(`${name}-${theme}.png`),
        animations: "disabled",
      });
    };
    if (process.env.INC001_CONFIGURATION_PHASE !== "admin") {
      await login(page, own);
      for (const theme of ["light", "dark"]) {
        const toggle = page.getByRole("button", {
          name: /^Activar tema (claro|oscuro)$/,
        });
        await expect(toggle).toBeVisible();
        if ((await page.locator("html").getAttribute("data-theme")) !== theme)
          await toggle.click();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await page.goto("/profile");
        await expect(
          page.getByRole("heading", {
            name: "Datos personales y contacto laboral",
            exact: true,
          }),
        ).toBeVisible();
        if (theme === "light") {
          await page
            .getByRole("button", { name: "Editar mi perfil", exact: true })
            .click();
          await page
            .getByLabel("Nombres", { exact: true })
            .fill(own.display_name);
          await page.getByLabel("Apellidos", { exact: true }).fill("QA");
          await page
            .getByLabel("Ciudad (opcional)", { exact: true })
            .fill("QA ciudad privada");
          await page
            .getByLabel("Teléfono laboral (opcional)", { exact: true })
            .fill("+51 999 123 456");
          await page
            .getByLabel("Anexo (opcional)", { exact: true })
            .fill("QA-12");
          await page
            .getByLabel("Cargo (opcional)", { exact: true })
            .fill("QA cargo privado");
          const personalSaved = page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname === "/api/v1/profile" &&
              response.request().method() === "PATCH",
          );
          await page
            .getByRole("button", { name: "Guardar mi perfil", exact: true })
            .click();
          const savedProfile = await personalSaved;
          expect(savedProfile.status()).toBe(200);
          own.display_name = (await savedProfile.json()).display_name;
          await page.getByLabel("Elegir foto", { exact: true }).setInputFiles({
            name: "qa-crop.png",
            mimeType: "image/png",
            buffer: Buffer.from(fixture.avatars.png, "base64"),
          });
          await page
            .getByRole("slider", { name: "Acercamiento", exact: true })
            .press("End");
          await page
            .getByRole("button", { name: "Restablecer encuadre", exact: true })
            .click();
          await expect(
            page.getByRole("slider", { name: "Acercamiento", exact: true }),
          ).toHaveValue("1");
          await page
            .getByRole("slider", { name: "Posición horizontal", exact: true })
            .press("Home");
          await shot("perfil-crop", ".profile-photo-crop-controls");
          const photoSaved = page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname === "/api/v1/profile/photo" &&
              response.request().method() === "PUT",
          );
          await page
            .getByRole("button", { name: "Guardar foto", exact: true })
            .click();
          expect((await photoSaved).status()).toBe(200);
        }
        const workCard = page.locator("section.card").filter({
          has: page.getByRole("heading", {
            name: "Datos personales y contacto laboral",
            exact: true,
          }),
        });
        await expect(workCard).toContainText(own.display_name);
        await workCard.scrollIntoViewIfNeeded();
        await shot("perfil-ficha");
        await page.goto("/permissions");
        await page
          .getByRole("button", { name: /^Trabajo con maestras Acciones sobre/ })
          .click();
        const provenance = page
          .locator(".profile-permission-provenance")
          .first();
        await expect(provenance).toBeVisible();
        await provenance.locator("summary").click();
        await expect(provenance).toContainText("Autor de asignación");
        await shot("permisos-procedencia", ".profile-permission-provenance");
        await page.goto("/security");
        await expect(
          page.getByRole("heading", {
            name: "Mi historial de seguridad",
            exact: true,
          }),
        ).toBeVisible();
        if (theme === "light") {
          const before = await (
            await page.request.get("/api/v1/auth/sessions")
          ).json();
          const currentBefore = before.results.find(
            (item: { is_current: boolean }) => item.is_current,
          );
          const current = page
            .locator(".own-session-list > li")
            .filter({ hasText: "Esta sesión" });
          await current
            .getByRole("button", { name: /^Editar alias de / })
            .click();
          await current
            .getByLabel("Alias de esta sesión (opcional)", { exact: true })
            .fill("QA navegador actual");
          const aliasSaved = page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname ===
                `/api/v1/auth/sessions/${currentBefore.id}` &&
              response.request().method() === "PATCH",
          );
          await current
            .getByRole("button", { name: "Guardar alias", exact: true })
            .click();
          const aliased = await aliasSaved;
          expect(aliased.status()).toBe(200);
          const record = await aliased.json();
          expect(record.started_at).toBe(currentBefore.started_at);
          const other = page
            .locator(".own-session-list > li")
            .filter({ hasNotText: "Esta sesión" })
            .filter({ hasText: "Sesión sin alias" })
            .first();
          await other.getByRole("checkbox").check();
          await page
            .getByRole("button", {
              name: "Revisar cierre de sesiones",
              exact: true,
            })
            .click();
          const review = page.getByRole("dialog", {
            name: "Revisar cierre de sesiones propias",
            exact: true,
          });
          await review
            .getByRole("checkbox", { name: /^Confirmo el cierre/ })
            .check();
          const closed = page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname ===
                "/api/v1/auth/sessions/revoke-selected" &&
              response.request().method() === "POST",
          );
          await review
            .getByRole("button", {
              name: "Confirmar cierre seleccionado",
              exact: true,
            })
            .click();
          expect((await closed).status()).toBe(200);
        }
        await shot("seguridad-sesiones", ".own-sessions");
        await shot("seguridad-historial", ".own-security-history-panel");
      }
      const current = page
        .locator(".own-session-list > li")
        .filter({ hasText: "Esta sesión" });
      await current.getByRole("checkbox").check();
      await page
        .getByRole("button", {
          name: "Revisar cierre de sesiones",
          exact: true,
        })
        .click();
      const review = page.getByRole("dialog", {
        name: "Revisar cierre de sesiones propias",
        exact: true,
      });
      await review
        .getByRole("checkbox", { name: /^Confirmo el cierre/ })
        .check();
      await review
        .getByRole("button", {
          name: "Confirmar cierre seleccionado",
          exact: true,
        })
        .click();
      await expect(
        page.getByRole("button", { name: "Entrar", exact: true }),
      ).toBeVisible();
    }
    await login(page, admin);
    await page.goto("/users");
    await page
      .getByLabel("Buscar nombre o correo", { exact: true })
      .fill(fixture.profiles.pending.email);
    await page.getByRole("button", { name: "Buscar", exact: true }).click();
    const pendingRow = page
      .locator("tbody tr")
      .filter({ hasText: fixture.profiles.pending.email });
    await pendingRow.getByRole("button", { name: /^Ver detalle de / }).click();
    const pendingDialog = page.getByRole("dialog", {
      name: "Detalle de usuario",
      exact: true,
    });
    await pendingDialog
      .locator("summary")
      .filter({ hasText: /^Reenviar invitación$/ })
      .click();
    const resendForm = pendingDialog.locator("details").filter({
      has: page.getByRole("button", {
        name: "Reenviar invitación",
        exact: true,
      }),
    });
    await resendForm
      .getByLabel("Motivo", { exact: true })
      .fill("QA reenvío sintético de Configuración");
    await resendForm
      .getByRole("checkbox", { name: /^Confirmo esta acción para / })
      .check();
    const resent = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          `/api/v1/users/${fixture.profiles.pending.id}/invitations/resend` &&
        response.request().method() === "POST",
    );
    await resendForm
      .getByRole("button", { name: "Reenviar invitación", exact: true })
      .click();
    expect((await resent).status()).toBe(200);
    await expect(pendingDialog).toContainText("Pendiente de aceptación");
    await expect(pendingDialog).toContainText("Vigencia:");
    await shot("usuarios-invitacion");
    await pendingDialog
      .getByRole("button", { name: "Cerrar", exact: true })
      .click();
    for (const theme of ["light", "dark"]) {
      const toggle = page.getByRole("button", {
        name: /^Activar tema (claro|oscuro)$/,
      });
      await expect(toggle).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== theme)
        await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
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
      const tools = page.locator(".account-review-tools");
      await expect(tools.locator("fieldset")).toBeEnabled();
      await tools.locator("summary").click();
      await tools
        .getByRole("checkbox", { name: own.display_name, exact: true })
        .check();
      await tools
        .getByRole("checkbox", { name: viewer.display_name, exact: true })
        .check();
      await expect(
        tools.getByRole("checkbox", { name: admin.display_name, exact: true }),
      ).toHaveCount(0);
      await tools
        .getByRole("combobox", {
          name: "Área para comparar permisos",
          exact: true,
        })
        .selectOption(fixture.scopes[0]);
      const compared = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
          "/api/v1/users/access-comparison",
      );
      await tools
        .getByRole("button", { name: "Comparar los dos usuarios", exact: true })
        .click();
      expect((await compared).status()).toBe(200);
      await expect(tools).toContainText("Solo consulta; no se copian permisos");
      await shot("usuarios-comparacion", ".account-review-tools");
      await expect(
        page.getByText("+51 999 123 456", { exact: true }),
      ).toHaveCount(0);
      await tools
        .getByRole("button", {
          name: "Preparar cierre de sesiones",
          exact: true,
        })
        .click();
      const batch = page.getByRole("dialog", {
        name: "Revisar cierre de sesiones de usuarios",
        exact: true,
      });
      await expect(batch).toBeInViewport({ ratio: 1 });
      await shot("usuarios-lote");
      if (theme === "light")
        await batch
          .getByRole("button", { name: "Cancelar", exact: true })
          .click();
      else {
        await batch
          .getByRole("checkbox", {
            name: "Confirmo el cierre de sesiones de estas personas",
            exact: true,
          })
          .check();
        const confirmed = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              "/api/v1/users/batch/confirm" &&
            response.request().method() === "POST",
        );
        await batch
          .getByRole("button", {
            name: "Confirmar cierre de sesiones de usuarios",
            exact: true,
          })
          .click();
        const result = await confirmed;
        expect(result.status()).toBe(200);
        expect((await result.json()).processed).toBe(2);
      }
      await page.goto("/audit");
      await page
        .getByRole("button", { name: "Línea de tiempo", exact: true })
        .click();
      await page
        .getByRole("checkbox", {
          name: "Agrupar por operación registrada",
          exact: true,
        })
        .check();
      await expect(
        page.getByRole("list", {
          name: "Línea de tiempo de actividad",
          exact: true,
        }),
      ).toBeVisible();
      await shot("actividad-timeline", ".activity-timeline");
      const recordedDetail = page
        .locator(".activity-timeline")
        .getByRole("button", { name: /^Ver detalle de / })
        .first();
      await recordedDetail.click();
      const eventDialog = page.getByRole("dialog", {
        name: "Detalle de actividad",
        exact: true,
      });
      await expect(eventDialog).toContainText("Antes y después registrados");
      await eventDialog
        .getByText("Referencias técnicas", { exact: true })
        .click();
      await expect(eventDialog).toContainText(
        "Operación registrada por el servidor",
      );
      await shot("actividad-detalle");
      await eventDialog
        .getByRole("button", { name: "Cerrar", exact: true })
        .click();
      const comparison = page.locator(".activity-period-comparison");
      await comparison
        .getByRole("button", { name: "Comparar dos periodos", exact: true })
        .click();
      await comparison
        .getByRole("button", { name: "Comparar resúmenes", exact: true })
        .click();
      await expect(
        comparison.locator(".activity-comparison-table"),
      ).toBeVisible();
      await shot("actividad-periodos", ".activity-period-comparison");
    }
    const logout = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/v1/auth/logout" &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: /^Menú de / }).click();
    await page
      .getByRole("dialog", { name: "Mi cuenta", exact: true })
      .getByRole("button", { name: "Cerrar sesión", exact: true })
      .click();
    expect((await logout).status()).toBe(204);
    await expect(
      page.getByRole("button", { name: "Entrar", exact: true }),
    ).toBeVisible();
    await login(page, fixture.team_profiles.supervisor);
    await page.goto("/users");
    await page
      .getByLabel("Buscar nombre o correo", { exact: true })
      .fill(fixture.run_id);
    await page.getByRole("button", { name: "Buscar", exact: true }).click();
    await expect(
      page.locator("tbody tr").filter({ hasText: own.email }),
    ).toHaveCount(1);
    await expect(
      page
        .locator("tbody tr")
        .filter({ hasText: fixture.team_profiles.unassigned.email }),
    ).toHaveCount(0);
    await shot("usuarios-supervisor-asignados");
    const supervisorLookup = page
      .locator("tbody tr")
      .filter({ hasText: own.email })
      .getByRole("button", { name: /^Consultar equipo y supervisor de / });
    await expect(supervisorLookup).toHaveCount(0);
    await expect(
      page.locator("tbody tr").filter({ hasText: own.email }),
    ).toContainText(
      "La consulta de esta asignación requiere administración del área.",
    );
    for (const context of extra)
      expect((await context.get("/api/v1/auth/me")).status()).toBe(403);
  } finally {
    for (const context of extra) await context.dispose();
  }
});

test("Configuracion visual ficha320 etiqueta actividad", async ({
  page,
}, info) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(10_000);
  await page.setViewportSize({ width: 320, height: 844 });
  const capture = async (name: string, theme: string) => {
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await page.screenshot({
      path: info.outputPath(`${name}-${theme}.png`),
      animations: "disabled",
    });
  };
  const changeTheme = async (theme: string) => {
    const toggle = page.getByRole("button", {
      name: /^Activar tema (claro|oscuro)$/,
    });
    await expect(toggle).toBeVisible();
    if ((await page.locator("html").getAttribute("data-theme")) !== theme)
      await toggle.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  };
  if (process.env.INC001_CONFIGURATION_PHASE !== "activity") {
    await login(page, fixture.team_profiles.operator);
    for (const theme of ["light", "dark"]) {
      await changeTheme(theme);
      await page.goto("/profile");
      const card = page.locator("section.card").filter({
        has: page.getByRole("heading", {
          name: "Datos personales y contacto laboral",
          exact: true,
        }),
      });
      await expect(card).toContainText(fixture.team_profiles.operator.email);
      await card.scrollIntoViewIfNeeded();
      const dimensions = await card.evaluate((element) => {
        const boundary = element.getBoundingClientRect();
        const text = [...element.querySelectorAll("li")].flatMap((item) => {
          const range = document.createRange();
          range.selectNodeContents(item);
          return [...range.getClientRects()].map((rect) => ({
            left: rect.left,
            right: rect.right,
          }));
        });
        return {
          left: boundary.left,
          right: boundary.right,
          width: element.clientWidth,
          scroll: element.scrollWidth,
          text,
        };
      });
      expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.width + 1);
      for (const text of dimensions.text) {
        expect(text.left).toBeGreaterThanOrEqual(dimensions.left);
        expect(text.right).toBeLessThanOrEqual(dimensions.right);
      }
      await capture("perfil-ficha-320", theme);
    }
    const logout = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/v1/auth/logout" &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: /^Menú de / }).click();
    await page
      .getByRole("dialog", { name: "Mi cuenta", exact: true })
      .getByRole("button", { name: "Cerrar sesión", exact: true })
      .click();
    expect((await logout).status()).toBe(204);
    await expect(
      page.getByRole("button", { name: "Entrar", exact: true }),
    ).toBeVisible();
  }
  await login(page, fixture.team_profiles.admin);
  const csrf = await (await page.request.get("/api/v1/auth/csrf")).json();
  const body = {
    action: "revoke_sessions",
    user_ids: [fixture.team_profiles.viewer.id],
  };
  const previewResponse = await page.request.post(
    "/api/v1/users/batch/preview",
    { data: body, headers: { "X-CSRFToken": csrf.csrf_token } },
  );
  expect(previewResponse.status()).toBe(200);
  const preview = await previewResponse.json();
  const result = await page.request.post("/api/v1/users/batch/confirm", {
    data: { ...body, token: preview.token, confirm: true },
    headers: { "X-CSRFToken": csrf.csrf_token },
  });
  expect(result.status()).toBe(200);
  const completed = await result.json();
  expect(completed.processed).toBe(1);
  expect(completed.revoked_sessions).toBe(0);
  for (const theme of ["light", "dark"]) {
    await changeTheme(theme);
    await page.goto("/audit");
    const actions = page.getByRole("combobox", { name: "Acción", exact: true });
    await expect(
      actions.locator('option[value="accounts.sessions.revoke"]'),
    ).toHaveText("Cierre administrativo de sesiones");
    await actions.selectOption("accounts.sessions.revoke");
    const loaded = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname === "/api/v1/access-events" &&
        url.searchParams.get("action") === "accounts.sessions.revoke"
      );
    });
    await page
      .getByRole("button", { name: "Aplicar filtros", exact: true })
      .click();
    expect((await loaded).status()).toBe(200);
    const row = page
      .locator("tbody tr")
      .filter({ hasText: fixture.team_profiles.admin.display_name });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Cierre administrativo de sesiones");
    await row.scrollIntoViewIfNeeded();
    await capture("actividad-etiqueta-320", theme);
  }
});

test("Configuracion recheck consulta Supervisor Admin", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(10_000);
  const target = fixture.team_profiles.operator;
  const supervisorRequests: string[] = [];
  let supervisorActive = false;
  page.on("request", (req) => {
    if (
      supervisorActive &&
      new URL(req.url()).pathname.endsWith("/team-assignment")
    )
      supervisorRequests.push(req.method());
  });
  const capture = async (name: string, theme: string) => {
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await page.screenshot({
      path: info.outputPath(`${name}-${theme}.png`),
      animations: "disabled",
    });
  };
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
    for (const role of ["admin", "supervisor"]) {
      const actor = fixture.team_profiles[role];
      await login(page, actor);
      supervisorActive = role === "supervisor";
      for (const theme of ["light", "dark"]) {
        const toggle = page.getByRole("button", {
          name: /^Activar tema (claro|oscuro)$/,
        });
        await expect(toggle).toBeVisible();
        if ((await page.locator("html").getAttribute("data-theme")) !== theme)
          await toggle.click();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await page.goto("/users");
        await page
          .getByLabel("Buscar nombre o correo", { exact: true })
          .fill(target.email);
        const searched = page.waitForResponse((response) => {
          const url = new URL(response.url());
          return (
            url.pathname === "/api/v1/users" &&
            url.searchParams.get("search") === target.email
          );
        });
        await page.getByRole("button", { name: "Buscar", exact: true }).click();
        expect((await searched).status()).toBe(200);
        const row = page.locator("tbody tr").filter({ hasText: target.email });
        await expect(row).toHaveCount(1);
        const lookup = row.getByRole("button", {
          name: /^Consultar equipo y supervisor de /,
        });
        if (role === "admin") {
          const response = page.waitForResponse(
            (result) =>
              new URL(result.url()).pathname ===
                `/api/v1/users/${target.id}/team-assignment` &&
              result.request().method() === "GET",
          );
          await lookup.click();
          expect((await response).status()).toBe(200);
          await expect(row).toContainText(
            fixture.team_profiles.supervisor.display_name,
          );
        } else {
          await expect(lookup).toHaveCount(0);
          await expect(row).toContainText(
            "La consulta de esta asignación requiere administración del área.",
          );
          expect(supervisorRequests).toEqual([]);
        }
        await row
          .locator('[data-label="Equipo y supervisor"]')
          .scrollIntoViewIfNeeded();
        await capture(`${width}-${role}-consulta`, theme);
        if (role === "supervisor") {
          const workResponse = page.waitForResponse(
            (result) => new URL(result.url()).pathname === "/api/v1/profile",
          );
          await page.goto("/profile");
          const work = await workResponse;
          expect(work.status()).toBe(200);
          expect((await work.json()).id).toBe(actor.id);
          const card = page.locator("section.card").filter({
            has: page.getByRole("heading", {
              name: "Datos personales y contacto laboral",
              exact: true,
            }),
          });
          await expect(card).toContainText(actor.email);
          await card.scrollIntoViewIfNeeded();
          await capture(`${width}-supervisor-ficha`, theme);
          expect(supervisorRequests).toEqual([]);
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
      supervisorActive = false;
    }
  }
});
