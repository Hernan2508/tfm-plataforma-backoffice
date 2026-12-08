import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fillSecret } from "../sensitive";

test("Invitacion checklist COM STC UI y payload interceptado", async ({
  page,
}, info) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(10_000);
  const fixture = JSON.parse(
    readFileSync(process.env.INC001_FIXTURES!, "utf8"),
  );
  const actor = fixture.profiles.users_multi;
  const visualOnly = process.env.INC001_CHECKLIST_VISUAL_ONLY === "1";
  let policy: "capture" | "gmail" = "capture";
  const posts: Array<Record<string, unknown>> = [];
  const mockGrantId = randomUUID();
  let template: Record<string, unknown> = {};
  await page.route("**/api/v1/auth/me", async (route) => {
    const actual = await route.fetch();
    if (!actual.ok()) return route.fulfill({ response: actual });
    const me = await actual.json();
    const contexts = [0, 1].map((index) => {
      const existing =
        me.configuration.contexts.find(
          (item: { scope_id: string }) =>
            item.scope_id === fixture.scopes[index],
        ) ?? me.configuration.contexts[0];
      return {
        ...existing,
        scope_id: fixture.scopes[index],
        role: "administrator",
        area: {
          ...fixture.areas[index],
          code: index === 0 ? "COM" : "STC",
          name: visualOnly
            ? index === 0
              ? "COM"
              : "STC"
            : index === 0
              ? "Comercial QA visual"
              : "Soporte técnico QA visual",
        },
      };
    });
    me.configuration.contexts = contexts;
    if (
      !me.capabilities.some(
        (grant: {
          capability: string;
          scope_id: string;
          resource_id: string | null;
        }) =>
          grant.capability === "accounts.create" &&
          grant.scope_id === fixture.scopes[1] &&
          grant.resource_id === null,
      )
    ) {
      const create = me.capabilities.find(
        (grant: { capability: string; resource_id: string | null }) =>
          grant.capability === "accounts.create" && grant.resource_id === null,
      );
      me.capabilities.push({
        ...create,
        id: mockGrantId,
        scope_id: fixture.scopes[1],
        resource_id: null,
      });
    }
    me.configuration.mail_policy = {
      mode: policy,
      recipient_policy: policy === "capture" ? "test_only" : "test_or_real",
    };
    await route.fulfill({ response: actual, json: me });
  });
  // Every create request is fulfilled locally: no POST reaches the backend or a mail transport.
  await page.route("**/api/v1/users", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const payload = route.request().postDataJSON();
    posts.push(payload);
    await route.fulfill({
      status: 201,
      json: {
        ...template,
        id: randomUUID(),
        status: "pending",
        first_name: payload.first_name,
        last_name: payload.last_name,
        display_name: `${payload.first_name} ${payload.last_name}`,
        email: payload.email,
      },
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
  const existing = await page.request.get(
    `/api/v1/users/${fixture.profiles.reader.id}`,
  );
  expect(existing.status()).toBe(200);
  template = await existing.json();
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
    for (const mode of ["light", "dark"]) {
      policy = mode === "light" ? "capture" : "gmail";
      const toggle = page.getByRole("button", {
        name: /^Activar tema (claro|oscuro)$/,
      });
      await expect(toggle).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== mode)
        await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
      await page.goto("/users");
      await page
        .locator("summary")
        .filter({ hasText: /^Invitar usuario$/ })
        .click();
      const form = page.locator("form").filter({
        has: page.getByRole("button", {
          name: "Enviar invitación",
          exact: true,
        }),
      });
      await form
        .getByLabel("Nombres", { exact: true })
        .fill("Persona QA visual");
      await form
        .getByLabel("Apellidos", { exact: true })
        .fill("Sin persistencia");
      await form
        .getByLabel("Correo electrónico", { exact: true })
        .fill(
          policy === "capture"
            ? "qa-ui@acceptance.test"
            : "qa-ui@example.invalid",
        );
      await expect(form).toContainText(
        policy === "capture"
          ? "Modo de pruebas"
          : "Admite direcciones reales válidas",
      );
      const group = form.getByRole("group", {
        name: "Áreas de acceso",
        exact: true,
      });
      if (visualOnly) {
        const submit = form.getByRole("button", {
          name: "Enviar invitación",
          exact: true,
        });
        await expect(group.getByText("COM", { exact: true })).toHaveCount(1);
        await expect(group.getByText("STC", { exact: true })).toHaveCount(1);
        await expect(submit.locator("svg")).toBeVisible();
        await expect(group).toContainText("1 de 2 áreas seleccionadas");
        expect(
          await form.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        await group.scrollIntoViewIfNeeded();
        await group.screenshot({
          path: info.outputPath(`visual-final-areas-${width}-${mode}.png`),
          animations: "disabled",
        });
        await submit.scrollIntoViewIfNeeded();
        await submit.screenshot({
          path: info.outputPath(`visual-final-boton-${width}-${mode}.png`),
          animations: "disabled",
        });
        await page.screenshot({
          path: info.outputPath(`visual-final-contexto-${width}-${mode}.png`),
          animations: "disabled",
        });
        expect(posts).toHaveLength(0);
        continue;
      }
      const com = group.getByRole("checkbox", { name: /^COM/ });
      const stc = group.getByRole("checkbox", { name: /^STC/ });
      await expect(com).toBeChecked();
      await expect(stc).not.toBeChecked();
      await expect(group).toContainText("1 de 2 áreas seleccionadas");
      await stc.focus();
      await stc.press("Space");
      await expect(group).toContainText("2 de 2 áreas seleccionadas");
      await com.focus();
      await com.press("Space");
      await expect(group).toContainText("1 de 2 áreas seleccionadas");
      await stc.focus();
      await stc.press("Space");
      await expect(group).toContainText("0 de 2 áreas seleccionadas");
      await form
        .getByRole("button", { name: "Enviar invitación", exact: true })
        .click();
      await expect(group).toHaveAttribute("aria-invalid", "true");
      await expect(group).toContainText("Selecciona al menos un área");
      expect(posts).toHaveLength(0);
      if (width === 1440 && mode === "light")
        await form.screenshot({
          path: info.outputPath("UI-simulada-checklist-error.png"),
          animations: "disabled",
        });
      await com.focus();
      await com.press("Space");
      await stc.focus();
      await stc.press("Space");
      await expect(group).toContainText("2 de 2 áreas seleccionadas");
      expect(
        await form.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
      await form.screenshot({
        path: info.outputPath(`UI-simulada-invitacion-${width}-${mode}.png`),
        animations: "disabled",
      });
      if (width === 320 && mode === "dark") {
        await form
          .getByRole("button", { name: "Enviar invitación", exact: true })
          .click();
        await expect.poll(() => posts.length).toBe(1);
        expect(posts[0]).toEqual({
          first_name: "Persona QA visual",
          last_name: "Sin persistencia",
          email: "qa-ui@example.invalid",
          area_ids: [fixture.areas[0].id, fixture.areas[1].id],
        });
        expect(posts[0]).not.toHaveProperty("scope_id");
      }
    }
  }
  expect(posts).toHaveLength(visualOnly ? 0 : 1);
});
