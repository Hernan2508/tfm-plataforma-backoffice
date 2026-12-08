import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fillSecret } from "../sensitive";

test("Invitacion roles por area permisos y revision UI interceptada", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(10_000);
  const fixture = JSON.parse(
    readFileSync(process.env.INC001_FIXTURES!, "utf8"),
  );
  const areas = [0, 1].map((index) => ({
    ...fixture.areas[index],
    code: index === 0 ? "COM" : "STC",
    name: index === 0 ? "COM" : "STC",
  }));
  const resources = [randomUUID(), randomUUID()];
  const grantId = randomUUID();
  const options = {
    areas: areas.map((area, index) => ({
      area,
      available_permissions: [
        { capability: "accounts.read", resource_id: null, delegable: true },
      ],
      resources: [
        {
          id: resources[index],
          name: `Maestra QA ${area.code}`,
          available_permissions: ["masters.read", "masters.import"].map(
            (capability) => ({
              capability,
              resource_id: resources[index],
              delegable: true,
            }),
          ),
        },
      ],
    })),
    role_templates: [
      {
        role: "viewer",
        version: 1,
        scope_capabilities: [],
        resource_capabilities: ["masters.read"],
        delegable_capabilities: [],
      },
      {
        role: "operator",
        version: 1,
        scope_capabilities: [],
        resource_capabilities: [
          "masters.read",
          "masters.edit",
          "masters.import",
          "masters.export",
        ],
        delegable_capabilities: [],
      },
      {
        role: "supervisor",
        version: 1,
        scope_capabilities: [],
        resource_capabilities: [
          "masters.read",
          "masters.edit",
          "masters.import",
          "masters.publish",
          "masters.export",
        ],
        delegable_capabilities: [],
      },
      {
        role: "administrator",
        version: 1,
        scope_capabilities: ["accounts.read"],
        resource_capabilities: [
          "masters.read",
          "masters.edit",
          "masters.import",
          "masters.structure",
          "masters.publish",
          "masters.export",
          "masters.delegate",
        ],
        delegable_capabilities: ["accounts.read", "masters.read"],
      },
    ],
  };
  await page.route("**/api/v1/auth/me", async (route) => {
    const actual = await route.fetch();
    if (!actual.ok()) return route.fulfill({ response: actual });
    const me = await actual.json();
    me.configuration.contexts = areas.map((area, index) => ({
      ...me.configuration.contexts[0],
      scope_id: fixture.scopes[index],
      role: "administrator",
      area,
    }));
    if (
      !me.capabilities.some(
        (g: { capability: string; scope_id: string }) =>
          g.capability === "accounts.create" &&
          g.scope_id === fixture.scopes[1],
      )
    ) {
      const create = me.capabilities.find(
        (g: { capability: string; resource_id: string | null }) =>
          g.capability === "accounts.create" && g.resource_id === null,
      );
      me.capabilities.push({
        ...create,
        id: grantId,
        scope_id: fixture.scopes[1],
      });
    }
    me.scopes = me.scopes.map(
      (scope: Record<string, unknown>, index: number) => ({
        ...scope,
        name: index === 0 ? "ámbito-a" : "ámbito-b",
      }),
    );
    await route.fulfill({ response: actual, json: me });
  });
  let optionGets = 0;
  await page.route("**/api/v1/users/invitation-options", async (route) => {
    optionGets++;
    return route.fulfill({ json: options });
  });
  let posted = false,
    notificationGets = 0;
  const posts: Record<string, unknown>[] = [];
  let template: Record<string, unknown> = {};
  await page.route("**/api/v1/users", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const payload = route.request().postDataJSON();
    posts.push(payload);
    posted = true;
    return route.fulfill({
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
  await page.route(/\/api\/v1\/notifications\?/, async (route) => {
    notificationGets++;
    return route.fulfill({
      json: {
        count: posted ? 1 : 0,
        unread_count: posted ? 1 : 0,
        next: null,
        previous: null,
        results: posted
          ? [
              {
                id: "53f447b6-c507-484a-938c-d05cba51c028",
                kind: "invitation.requested",
                title: "Invitación solicitada",
                message:
                  "Se registró una solicitud de invitación. Consulta su estado en Usuarios.",
                target_url: "/users",
                created_at: new Date().toISOString(),
                read_at: null,
                master_context: null,
              },
            ]
          : [],
      },
    });
  });
  await page.goto("/login");
  await page
    .getByLabel("Correo", { exact: true })
    .fill(fixture.profiles.users_multi.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    fixture.profiles.users_multi.password,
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
  await page.goto("/users");
  await page
    .locator("summary")
    .filter({ hasText: /^Invitar usuario$/ })
    .click();
  const form = page
    .locator("form")
    .filter({
      has: page.getByRole("button", { name: "Enviar invitación", exact: true }),
    });
  await expect.poll(() => optionGets).toBeGreaterThan(0);
  await form.getByLabel("Nombres", { exact: true }).fill("Persona QA");
  await form.getByLabel("Apellidos", { exact: true }).fill("Sin persistencia");
  const email = form.getByLabel("Correo electrónico", { exact: true });
  await email.fill("qa-roles@acceptance.test");
  const submit = form.getByRole("button", {
    name: "Enviar invitación",
    exact: true,
  });
  const reviewed = form.getByRole("checkbox", {
    name: "He revisado las áreas, los roles y los permisos seleccionados.",
    exact: true,
  });
  const com = form.getByRole("region", { name: "Acceso en COM", exact: true });
  const group = form.getByRole("group", {
    name: "Áreas de acceso",
    exact: true,
  });
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("Selecciona un rol");
  expect(posts).toHaveLength(0);
  await group.getByRole("checkbox", { name: "STC", exact: true }).check();
  const stc = form.getByRole("region", { name: "Acceso en STC", exact: true });
  for (const area of ["COM", "STC"]) {
    await expect(
      form.getByLabel(`Rol en ${area}`, { exact: true }).locator("option"),
    ).toHaveText([
      "Selecciona un rol",
      "Visor",
      "Operador",
      "Supervisor",
      "Administrador",
    ]);
  }
  await form.getByLabel("Rol en COM", { exact: true }).selectOption("operator");
  await form.getByLabel("Rol en STC", { exact: true }).selectOption("viewer");
  await expect(com.locator('input[type="checkbox"]:checked')).toHaveCount(0);
  await expect(stc.locator('input[type="checkbox"]:checked')).toHaveCount(0);
  async function propose() {
    await com
      .getByRole("button", {
        name: "Proponer permisos base de Operador",
        exact: true,
      })
      .click();
    await stc
      .getByRole("button", {
        name: "Proponer permisos base de Visor",
        exact: true,
      })
      .click();
  }
  await propose();
  for (const region of [com, stc])
    await region.locator("details.organization-resource > summary").click();
  await expect(com.locator('input[type="checkbox"]:checked')).toHaveCount(2);
  await expect(stc.locator('input[type="checkbox"]:checked')).toHaveCount(1);
  for (const delegation of await form
    .getByRole("checkbox", {
      name: "Puede conceder esta acción a otras personas",
      exact: true,
    })
    .all())
    await expect(delegation).not.toBeChecked();
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("Revisa y confirma");
  expect(posts).toHaveLength(0);
  await reviewed.check();
  await email.fill("qa-roles-final@acceptance.test");
  await expect(reviewed).not.toBeChecked();
  await reviewed.check();
  await form
    .getByLabel("Rol en STC", { exact: true })
    .selectOption("supervisor");
  await expect(reviewed).not.toBeChecked();
  await form.getByLabel("Rol en STC", { exact: true }).selectOption("viewer");
  await stc
    .getByRole("button", {
      name: "Proponer permisos base de Visor",
      exact: true,
    })
    .click();
  await reviewed.check();
  const readChoice = com
    .locator('details.organization-resource input[type="checkbox"]')
    .first();
  await readChoice.uncheck();
  await expect(reviewed).not.toBeChecked();
  await readChoice.check();
  await reviewed.check();
  await group.getByRole("checkbox", { name: "STC", exact: true }).uncheck();
  await expect(reviewed).not.toBeChecked();
  await group.getByRole("checkbox", { name: "STC", exact: true }).check();
  await form.getByLabel("Rol en STC", { exact: true }).selectOption("viewer");
  await stc
    .getByRole("button", {
      name: "Proponer permisos base de Visor",
      exact: true,
    })
    .click();
  await stc.locator("details.organization-resource > summary").click();
  await reviewed.check();
  const review = form.getByRole("region", {
    name: "Resumen de la invitación",
    exact: true,
  });
  await expect(review).toContainText("COM · Operador");
  await expect(review).toContainText("STC · Visor");
  await expect(review).not.toContainText("Puede conceder a otros");
  for (const width of [1440, 320])
    for (const mode of ["light", "dark"]) {
      await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
      if ((await page.locator("html").getAttribute("data-theme")) !== mode)
        await page
          .getByRole("button", { name: /^Activar tema (claro|oscuro)$/ })
          .click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      expect(
        await form.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      expect(await page.locator("body").innerText()).not.toMatch(
        /ámbito-[ab]/i,
      );
      await form.screenshot({
        path: info.outputPath(`roles-${width}-${mode}-formulario.png`),
        animations: "disabled",
      });
      for (const [name, locator] of [
        ["COM", com],
        ["STC", stc],
        ["resumen", review],
      ] as const) {
        await locator.scrollIntoViewIfNeeded();
        await locator.screenshot({
          path: info.outputPath(`roles-${width}-${mode}-${name}.png`),
          animations: "disabled",
        });
        await page.screenshot({
          path: info.outputPath(`roles-${width}-${mode}-${name}-contexto.png`),
          animations: "disabled",
        });
      }
    }
  const before = notificationGets;
  await submit.click();
  await expect.poll(() => posts.length).toBe(1);
  const permissions = (index: number, capabilities: string[]) =>
    capabilities.map((capability) => ({
      capability,
      resource_id: resources[index],
      delegable: false,
    }));
  expect(posts[0]).toEqual({
    first_name: "Persona QA",
    last_name: "Sin persistencia",
    email: "qa-roles-final@acceptance.test",
    area_assignments: [
      {
        area_id: areas[0].id,
        role: "operator",
        permissions: permissions(0, ["masters.import", "masters.read"]),
      },
      {
        area_id: areas[1].id,
        role: "viewer",
        permissions: permissions(1, ["masters.read"]),
      },
    ],
  });
  expect(posts[0]).not.toHaveProperty("area_ids");
  expect(posts[0]).not.toHaveProperty("scope_id");
  await expect.poll(() => notificationGets).toBeGreaterThan(before);
  await expect(page.getByLabel("1 sin leer", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "Notificaciones", exact: true })
    .click();
  const notice = page.getByRole("dialog", {
    name: "Notificaciones",
    exact: true,
  });
  await expect(notice).toContainText("Invitación solicitada");
  await notice.screenshot({
    path: info.outputPath("campana-refrescada-mock.png"),
    animations: "disabled",
  });
});
