import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fillSecret, textContrastSample } from "../sensitive";

test("Roles membresia secundaria Admin revision y conflicto UI mock", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(10_000);
  const fixture = JSON.parse(
    readFileSync(process.env.INC001_FIXTURES!, "utf8"),
  );
  const area = [0, 1].map((i) => ({
    ...fixture.areas[i],
    code: i ? "STC" : "COM",
    name: i ? "STC" : "COM",
  }));
  const resourceId = randomUUID();
  const compactVisual = process.env.INC001_SECONDARY_PHASE === "compact-visual";
  const catalogFocus =
    compactVisual || process.env.INC001_SECONDARY_PHASE === "catalog-focus";
  const preservedId = randomUUID();
  const hiddenResourceId = randomUUID();
  let blockReview = false;
  let supervisor = false,
    saved = false,
    conflict = false;
  const stableIds = Array.from({ length: 14 }, () => randomUUID());
  await page.route("**/api/v1/auth/me", async (route) => {
    const actual = await route.fetch();
    if (!actual.ok()) return route.fulfill({ response: actual });
    const me = await actual.json();
    me.configuration.contexts = area.map((a, i) => ({
      ...me.configuration.contexts[0],
      scope_id: fixture.scopes[i],
      area: a,
      role: supervisor ? "supervisor" : "administrator",
      users_scope: supervisor ? "team" : "area",
    }));
    const caps = [
      "accounts.read",
      "accounts.update",
      "capabilities.read",
      "capabilities.grant",
      "capabilities.revoke",
      "accounts.deactivate",
      "accounts.reactivate",
    ];
    const base = me.capabilities[0];
    me.capabilities = area.flatMap((_, i) =>
      caps.map((capability, j) => ({
        ...base,
        id: stableIds[i * 7 + j],
        capability,
        scope_id: fixture.scopes[i],
        resource_id: null,
        delegable: true,
      })),
    );
    return route.fulfill({ response: actual, json: me });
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
  const source = await page.request.get(
    `/api/v1/users/${fixture.profiles.reader.id}`,
  );
  expect(source.status()).toBe(200);
  const original = await source.json();
  const memberships = () => [
    { id: stableIds[0], area: area[0], role: "viewer" },
    {
      id: stableIds[1],
      area: area[1],
      role: saved ? "administrator" : "operator",
    },
  ];
  const user = () => ({
    ...original,
    scope_id: fixture.scopes[0],
    first_name: "Persona QA",
    last_name: "Multiárea",
    display_name: "Persona QA Multiárea",
    email: "qa-secondary@acceptance.test",
    area_memberships: memberships().map(({ area, role }) => ({ area, role })),
  });
  const permissions = [
    { capability: "accounts.read", resource_id: null, delegable: true },
    { capability: "masters.read", resource_id: resourceId, delegable: true },
    { capability: "masters.edit", resource_id: resourceId, delegable: false },
  ];
  const preserved = {
    capability: "masters.export",
    resource_id: hiddenResourceId,
    delegable: false,
  };
  const preservedGrant = {
    ...preserved,
    id: preservedId,
    user_id: original.id,
    scope_id: fixture.scopes[1],
    granted_by: fixture.profiles.users_multi.id,
    granted_at: "2026-10-01T12:00:00Z",
    effective_scope: "area",
  };
  const templates = ["viewer", "operator", "supervisor", "administrator"].map(
    (role) => ({
      role,
      version: 1,
      scope_capabilities: [],
      resource_capabilities: ["masters.read"],
      delegable_capabilities: [],
    }),
  );
  let reads = 0;
  const queriedAreas: (string | null)[] = [];
  const previews: Record<string, unknown>[] = [];
  const confirms: Record<string, unknown>[] = [];
  const planHash =
    "6bc06396abf5bb7d356abc46f2390da9af4884b4c6a692c8867a111cf511ae7c";
  const snapshot = (id: string | null) => ({
    user_id: original.id,
    revision: saved ? 5 : 4,
    primary_area: area[0],
    access_area: id === area[1].id ? area[1] : area[0],
    memberships: memberships(),
    manageable_areas: area.map((a) => ({
      area: a,
      available_permissions: [permissions[0]],
      resources: [
        {
          id: resourceId,
          name: "Maestra QA STC",
          available_permissions: permissions.slice(1),
        },
      ],
    })),
    role_templates: templates,
    permissions: catalogFocus && id === area[1].id ? [preservedGrant] : [],
    preserved_permission_ids:
      catalogFocus && id === area[1].id ? [preservedId] : [],
    available_actions: supervisor
      ? ["preview", "confirm"]
      : ["preview", "confirm", "update_area_access"],
    blockers: [
      {
        code: "move_multiple_memberships",
        message: "AVISO_TRASLADO_NO_DEBE_MOSTRARSE",
      },
    ],
    invitation: {
      delivery: null,
      state: "unavailable",
      expires_at: null,
      activated_at: null,
      can_resend: false,
    },
  });
  await page.route(/\/api\/v1\/users(?:\/|\?|$)/, async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    const suffix = url.pathname.slice("/api/v1/users".length);
    if (suffix === `/${original.id}/access-management/preview`) {
      const body = req.postDataJSON();
      previews.push(body);
      if (conflict)
        return route.fulfill({
          status: 409,
          json: {
            code: "area_assignment_conflict",
            message: "PRIVATE_BACKEND_MESSAGE",
            fields: {},
          },
        });
      return route.fulfill({
        json: {
          revision: 4,
          mode: "area_access",
          plan_hash: planHash,
          can_confirm: !blockReview,
          blockers: blockReview
            ? [
                {
                  code: "qa_review_blocked",
                  message:
                    "Revisión sintética bloqueada para corregir la propuesta.",
                },
              ]
            : [],
          effects: {
            primary_area_before: area[0],
            primary_area_after: area[0],
            memberships_before: memberships(),
            memberships_after: memberships().map((member) => ({
              ...member,
              role:
                member.area.id === area[1].id ? "administrator" : member.role,
            })),
            grants_to_add: permissions,
            grants_to_revoke: [],
            sessions_to_close: 1,
            links_to_invalidate: 0,
            assignment_count_to_end: 0,
            assignments_to_end: [],
          },
        },
      });
    }
    if (suffix === `/${original.id}/access-management/confirm`) {
      confirms.push(req.postDataJSON());
      saved = true;
      return route.fulfill({ json: { user: user(), revision: 5 } });
    }
    if (req.method() !== "GET")
      throw new Error("Mutación inesperada bloqueada por QA");
    if (suffix === `/${original.id}/access-management`) {
      reads++;
      queriedAreas.push(url.searchParams.get("area_id"));
      return route.fulfill({ json: snapshot(url.searchParams.get("area_id")) });
    }
    if (suffix === `/${original.id}`) return route.fulfill({ json: user() });
    if (suffix === "")
      return route.fulfill({
        json: { count: 1, next: null, previous: null, results: [user()] },
      });
    return route.continue();
  });
  const url = `/users/${original.id}?mode=permissions`;
  await page.goto(url);
  const modal = page.getByRole("dialog", {
    name: "Roles y permisos",
    exact: true,
  });
  await expect(modal.getByLabel("Rol en COM", { exact: true })).toHaveValue(
    "viewer",
  );
  await modal
    .getByLabel("Área de roles y permisos", { exact: true })
    .selectOption(area[1].id);
  await expect(modal.getByLabel("Rol en STC", { exact: true })).toHaveValue(
    "operator",
  );
  expect(queriedAreas.at(-1)).toBe(area[1].id);
  await expect(modal).not.toContainText("AVISO_TRASLADO");
  await expect(
    modal.getByLabel("Motivo del cambio de acceso", { exact: true }),
  ).toHaveCount(0);
  await modal
    .getByLabel("Rol en STC", { exact: true })
    .selectOption("administrator");
  await modal.locator("details.organization-resource > summary").click();
  const choices = modal.locator(
    ".access-permission-option > label:first-child input",
  );
  await expect(choices).toHaveCount(3);
  for (const choice of await choices.all()) await expect(choice).toBeChecked();
  const delegation = modal.getByRole("checkbox", {
    name: "Puede conceder esta acción a otras personas",
    exact: true,
  });
  await expect(delegation).toHaveCount(2);
  for (const choice of await delegation.all())
    await expect(choice).toBeChecked();
  if (compactVisual) {
    await expect(
      modal.getByRole("button", {
        name: "Aplicar todos los permisos disponibles",
        exact: true,
      }),
    ).toHaveCount(0);
    for (const [width, mode] of [
      [1440, "light"],
      [320, "dark"],
    ] as const) {
      await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
      if ((await page.locator("html").getAttribute("data-theme")) !== mode)
        await page
          .locator('button[aria-label^="Activar tema"]')
          .evaluate((button: HTMLButtonElement) => button.click());
      const actions = modal.locator(".access-form-actions");
      const primary = actions.locator("button.access-primary"),
        discard = actions.locator("button.access-discard");
      await actions.scrollIntoViewIfNeeded();
      const boxes = await actions.evaluate((el) =>
        Array.from(el.querySelectorAll("button")).map((button) => {
          const b = button.getBoundingClientRect();
          return { x: b.x, y: b.y, width: b.width, height: b.height };
        }),
      );
      expect(boxes).toHaveLength(2);
      if (width === 1440) {
        expect(Math.abs(boxes[0].height - 44)).toBeLessThanOrEqual(1);
        expect(Math.abs(boxes[1].height - 44)).toBeLessThanOrEqual(1);
        expect(Math.abs(boxes[0].y - boxes[1].y)).toBeLessThanOrEqual(1);
        expect(boxes[1].x - boxes[0].x - boxes[0].width).toBeGreaterThanOrEqual(
          0,
        );
        expect(boxes[1].x - boxes[0].x - boxes[0].width).toBeLessThanOrEqual(
          16,
        );
        expect(boxes[1].width).toBeLessThan(300);
      }
      expect(
        await actions.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      expect(
        await modal.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await actions.screenshot({
        path: info.outputPath(`compacto-acciones-${width}-${mode}.png`),
        animations: "disabled",
      });
      await page.screenshot({
        path: info.outputPath(`compacto-contexto-${width}-${mode}.png`),
        animations: "disabled",
      });
      if (width === 1440) {
        await primary.hover();
        expect(await textContrastSample(primary)).toBeGreaterThanOrEqual(4.5);
        await actions.screenshot({
          path: info.outputPath("compacto-hover-revisar-1440-light.png"),
          animations: "disabled",
        });
        await discard.hover();
        expect(await textContrastSample(discard)).toBeGreaterThanOrEqual(4.5);
        await primary.focus();
        await primary.press("Tab");
        await expect(discard).toBeFocused();
        expect(
          await discard.evaluate((el) => {
            const css = getComputedStyle(el);
            return (
              (css.outlineStyle !== "none" &&
                parseFloat(css.outlineWidth) > 0) ||
              css.boxShadow !== "none"
            );
          }),
        ).toBe(true);
        await actions.screenshot({
          path: info.outputPath("compacto-foco-descartar-1440-light.png"),
          animations: "disabled",
        });
      }
      const card = modal
        .locator(".access-info-card")
        .filter({ hasText: "Al elegir Administrador" });
      await expect(card).toContainText("se proponen los permisos autorizados");
      await card.scrollIntoViewIfNeeded();
      await card.screenshot({
        path: info.outputPath(`compacto-tarjeta-${width}-${mode}.png`),
        animations: "disabled",
      });
    }
    expect(previews).toHaveLength(0);
    expect(confirms).toHaveLength(0);
    return;
  }
  if (catalogFocus) {
    await expect(
      modal.getByRole("button", {
        name: "Aplicar todos los permisos disponibles",
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(
      modal.locator(".access-info-card").filter({ hasText: "Al elegir Admin" }),
    ).toBeVisible();
    expect(
      (await modal.locator("summary").allTextContents()).join(" "),
    ).not.toMatch(/ámbito-b/i);
    blockReview = true;
    await modal
      .getByLabel("Rol en STC", { exact: true })
      .selectOption("operator");
    await modal
      .getByRole("button", {
        name: "Proponer permisos base de Operador",
        exact: true,
      })
      .click();
    await modal
      .getByRole("button", {
        name: "Revisar cambios de rol y permisos",
        exact: true,
      })
      .click();
    await expect(modal.locator(".organization-review")).toBeVisible();
    await expect(
      modal.getByRole("button", {
        name: "Confirmar rol y permisos",
        exact: true,
      }),
    ).toBeDisabled();
    await expect(
      modal.getByRole("button", { name: "Volver a la propuesta", exact: true }),
    ).toBeEnabled();
    expect(confirms).toHaveLength(0);
    const operatorPayload = previews.at(-1)!;
    expect(operatorPayload.permissions).toEqual(
      expect.arrayContaining([
        preserved,
        {
          capability: "masters.read",
          resource_id: resourceId,
          delegable: false,
        },
      ]),
    );
    expect(operatorPayload.permissions).toHaveLength(2);
    await modal
      .getByRole("button", { name: "Volver a la propuesta", exact: true })
      .click();
    blockReview = false;
    await modal
      .getByLabel("Rol en STC", { exact: true })
      .selectOption("administrator");
    await captures("propuesta");
    await modal
      .getByRole("button", {
        name: "Revisar cambios de rol y permisos",
        exact: true,
      })
      .click();
    await expect(modal.locator(".organization-review")).toBeVisible();
    const adminPayload = previews.at(-1)!;
    expect(adminPayload).toMatchObject({
      mode: "area_access",
      expected_revision: 4,
      area_id: area[1].id,
      role: "administrator",
    });
    expect(adminPayload.permissions).toHaveLength(4);
    expect(adminPayload.permissions).toEqual(
      expect.arrayContaining([...permissions, preserved]),
    );
    await captures("revision");
    await modal.getByRole("checkbox", { name: /^He revisado el área/ }).check();
    await modal
      .getByRole("button", { name: "Confirmar rol y permisos", exact: true })
      .click();
    await expect.poll(() => confirms.length).toBe(1);
    expect(confirms[0]).toEqual({ ...adminPayload, plan_hash: planHash });
    expect(user().scope_id).toBe(fixture.scopes[0]);
    return;
  }
  if (process.env.INC001_SECONDARY_PHASE === "visual-sections") {
    await captures("propuesta");
    await modal
      .getByRole("button", {
        name: "Revisar cambios de rol y permisos",
        exact: true,
      })
      .click();
    await expect(modal.locator(".organization-review")).toBeVisible();
    await captures("revision");
    expect(confirms).toHaveLength(0);
    return;
  }
  const beforeDirty = reads;
  await modal
    .getByLabel("Área de roles y permisos", { exact: true })
    .selectOption(area[0].id);
  await expect(modal).toContainText(
    "Cambiar de área descartará la propuesta pendiente.",
  );
  expect(reads).toBe(beforeDirty);
  await modal
    .getByRole("button", { name: "Seguir editando", exact: true })
    .click();
  await expect(modal.getByLabel("Rol en STC", { exact: true })).toHaveValue(
    "administrator",
  );
  async function captures(phase: string) {
    for (const width of [1440, 320])
      for (const mode of catalogFocus
        ? [width === 1440 ? "light" : "dark"]
        : ["light", "dark"]) {
        await page.setViewportSize({
          width,
          height: width === 320 ? 844 : 900,
        });
        if ((await page.locator("html").getAttribute("data-theme")) !== mode)
          await page
            .locator('button[aria-label^="Activar tema"]')
            .evaluate((button: HTMLButtonElement) => button.click());
        await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        expect(
          await modal.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        if (catalogFocus && phase === "propuesta") {
          const actions = modal.locator(".access-form-actions");
          await actions.scrollIntoViewIfNeeded();
          const primary = actions.locator("button.access-primary"),
            discard = actions.locator("button.access-discard");
          const geometry = await actions.evaluate((el) =>
            Array.from(el.querySelectorAll("button")).map((button) => {
              const box = button.getBoundingClientRect();
              return {
                x: box.x,
                y: box.y,
                width: box.width,
                height: box.height,
                color: getComputedStyle(button).backgroundColor,
              };
            }),
          );
          expect(geometry).toHaveLength(2);
          expect(geometry[0].color).not.toBe(geometry[1].color);
          if (width === 1440) {
            expect(Math.abs(geometry[0].height - 44)).toBeLessThanOrEqual(1);
            expect(Math.abs(geometry[1].height - 44)).toBeLessThanOrEqual(1);
            expect(
              Math.abs(geometry[0].height - geometry[1].height),
            ).toBeLessThanOrEqual(1);
            expect(Math.abs(geometry[0].y - geometry[1].y)).toBeLessThanOrEqual(
              1,
            );
          }
          expect(
            await actions.evaluate((el) => el.scrollWidth <= el.clientWidth),
          ).toBe(true);
          expect(
            await actions.evaluate((el) =>
              Array.from(
                el.closest("form")!.querySelectorAll(".access-info-card"),
              ).every(
                (note) =>
                  !!(
                    note.compareDocumentPosition(el) &
                    Node.DOCUMENT_POSITION_FOLLOWING
                  ),
              ),
            ),
          ).toBe(true);
          await expect(primary).toBeVisible();
          await expect(discard).toBeVisible();
          await actions.screenshot({
            path: info.outputPath(`acciones-${width}-${mode}.png`),
            animations: "disabled",
          });
          await page.screenshot({
            path: info.outputPath(`acciones-${width}-${mode}-contexto.png`),
            animations: "disabled",
          });
          if (width === 1440) {
            for (const [name, button] of [
              ["revisar", primary],
              ["descartar", discard],
            ] as const) {
              await button.hover();
              expect(await textContrastSample(button)).toBeGreaterThanOrEqual(
                4.5,
              );
              await actions.screenshot({
                path: info.outputPath(`hover-${name}-${width}-${mode}.png`),
                animations: "disabled",
              });
            }
          }
          const note = modal
            .locator(".access-info-card")
            .filter({ hasText: "Al elegir Admin" });
          await note.scrollIntoViewIfNeeded();
          await note.screenshot({
            path: info.outputPath(`tarjeta-admin-${width}-${mode}.png`),
            animations: "disabled",
          });
        }
        const section =
          phase === "propuesta"
            ? modal.locator(".invitation-area-access")
            : modal.locator(".organization-review");
        const top =
          phase === "propuesta"
            ? modal.getByLabel("Área de roles y permisos", { exact: true })
            : modal.locator(".account-data");
        await top.scrollIntoViewIfNeeded();
        await top.screenshot({
          path: info.outputPath(`${phase}-${width}-${mode}-cabecera.png`),
          animations: "disabled",
        });
        await page.screenshot({
          path: info.outputPath(
            `${phase}-${width}-${mode}-cabecera-contexto.png`,
          ),
          animations: "disabled",
        });
        await section.scrollIntoViewIfNeeded();
        await section.screenshot({
          path: info.outputPath(`${phase}-${width}-${mode}-panel.png`),
          animations: "disabled",
        });
        await page.screenshot({
          path: info.outputPath(`${phase}-${width}-${mode}-contexto.png`),
          animations: "disabled",
        });
      }
  }
  await captures("propuesta");
  const expected = {
    mode: "area_access",
    expected_revision: 4,
    area_id: area[1].id,
    role: "administrator",
    permissions,
  };
  await modal
    .getByRole("button", {
      name: "Revisar cambios de rol y permisos",
      exact: true,
    })
    .click();
  await expect(
    modal.getByRole("heading", {
      name: "Revisar efectos del cambio",
      exact: true,
    }),
  ).toBeVisible();
  expect(previews).toEqual([expected]);
  expect(confirms).toHaveLength(0);
  await expect(
    modal
      .locator("dt")
      .filter({ hasText: /^Rol anterior$/ })
      .locator(".."),
  ).toContainText("Operador");
  await expect(
    modal
      .locator("dt")
      .filter({ hasText: /^Rol propuesto$/ })
      .locator(".."),
  ).toContainText("Administrador");
  await expect(
    modal
      .locator("dt")
      .filter({ hasText: /^Área editada$/ })
      .locator(".."),
  ).toContainText("STC");
  await modal
    .locator("summary")
    .filter({ hasText: /^Todos los permisos finales/ })
    .click();
  await captures("revision");
  await modal.getByRole("checkbox", { name: /^He revisado el área/ }).check();
  const beforeSave = reads;
  await modal
    .getByRole("button", { name: "Confirmar rol y permisos", exact: true })
    .click();
  await expect.poll(() => confirms.length).toBe(1);
  expect(confirms[0]).toEqual({ ...expected, plan_hash: planHash });
  await expect.poll(() => reads).toBeGreaterThan(beforeSave);
  expect(user().scope_id).toBe(fixture.scopes[0]);
  expect(user().area_memberships[0]).toEqual({ area: area[0], role: "viewer" });
  await expect(modal.getByLabel("Rol en STC", { exact: true })).toHaveValue(
    "administrator",
  );
  conflict = true;
  await modal
    .getByLabel("Rol en STC", { exact: true })
    .selectOption("operator");
  const beforeConflict = reads;
  await modal
    .getByRole("button", {
      name: "Revisar cambios de rol y permisos",
      exact: true,
    })
    .click();
  await expect(modal.getByRole("alert")).toContainText(
    "retira las asignaciones de equipo incompatibles",
  );
  await expect(
    modal.getByRole("button", {
      name: "Actualizar estado antes de continuar",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(modal).not.toContainText("PRIVATE_BACKEND_MESSAGE");
  expect(reads).toBe(beforeConflict);
  await modal
    .getByRole("alert")
    .screenshot({ path: info.outputPath("conflicto-equipo-especifico.png") });
  await modal
    .getByRole("button", { name: "Descartar propuesta", exact: true })
    .click();
  supervisor = true;
  await page.goto(url);
  await expect(modal).toContainText("El rol no es editable");
  await expect(modal.getByLabel(/^Rol en /)).toHaveCount(0);
  await expect(
    modal.getByRole("button", {
      name: "Revisar cambios de permisos",
      exact: true,
    }),
  ).toBeVisible();
  expect(confirms).toHaveLength(1);
});
