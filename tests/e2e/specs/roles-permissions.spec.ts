import { test, expect, type Locator } from "@playwright/test";
import {
  organizationMe,
  organizationUser,
  organizationManagement,
  organizationPreview,
} from "../../../frontend/src/features/accounts/organizationFixtures";
import type {
  AccessManagement,
  AccessPermission,
  AccessProposal,
} from "../../../frontend/src/features/accounts/organizationModel";

const areas = [
  { id: "area-a", code: "COM", name: "Área sintética COM" },
  { id: "area-b", code: "STC", name: "Área sintética STC" },
];
const option = (
  capability: AccessPermission["capability"],
  resource_id: string | null = null,
  delegable = true,
): AccessPermission => ({ capability, resource_id, delegable });
const available = [
  option("accounts.read"),
  option("accounts.deactivate"),
  option("capabilities.read"),
  option("capabilities.grant"),
  option("audit.read"),
];
const resource = (id: string, name: string) => ({
  id,
  name,
  available_permissions: [
    option("masters.read", id),
    option("masters.edit", id, false),
  ],
});
const resources = [
  resource("matrix-com", "Matriz Única"),
  resource("personal-com", "Maestra Personal"),
];
const retained = option("masters.export", "retired-master", true);
const selected = [
  option("accounts.read"),
  option("masters.read", "matrix-com"),
  retained,
];
const user = {
  ...organizationUser,
  area_memberships: areas.map((area) => ({ area, role: "viewer" as const })),
};
const me = {
  ...organizationMe,
  user: { ...organizationMe.user, display_name: "Mi cuenta sintética" },
};

function snapshot(areaId: string, readonly: boolean): AccessManagement {
  const activeArea = areas.find((area) => area.id === areaId)!;
  const permissions = areaId === "area-a" ? selected : [];
  return {
    ...organizationManagement,
    access_area: activeArea,
    primary_area: areas[0],
    memberships: areas.map((area) => ({
      id: `membership-${area.id}`,
      area,
      role: "viewer",
    })),
    available_actions: readonly
      ? []
      : ["preview", "confirm", "update_area_access"],
    manageable_areas: [
      { area: areas[0], available_permissions: available, resources },
      {
        area: areas[1],
        available_permissions: [option("accounts.read")],
        resources: [resource("backs-stc", "Backs Agrupados")],
      },
    ],
    permissions: permissions.map((permission, index) => ({
      ...organizationMe.capabilities[0],
      ...permission,
      id:
        permission.resource_id === "retired-master"
          ? "preserved"
          : `grant-${index}`,
      user_id: user.id,
      granted_by: "actor",
    })),
    preserved_permission_ids: areaId === "area-a" ? ["preserved"] : [],
  };
}

async function finishMotion(locator: Locator) {
  await expect
    .poll(
      () =>
        locator.evaluate((node) =>
          node
            .getAnimations({ subtree: true })
            .filter((animation) => {
              const target = (animation.effect as KeyframeEffect | null)
                ?.target;
              const timing = animation.effect?.getComputedTiming();
              if (
                !(target instanceof Element) ||
                !target.checkVisibility() ||
                getComputedStyle(target).visibility !== "visible"
              )
                return false;
              for (
                let ancestor = target.parentElement;
                ancestor;
                ancestor = ancestor.parentElement
              ) {
                if (
                  ancestor instanceof HTMLDetailsElement &&
                  !ancestor.open &&
                  !ancestor.querySelector(":scope > summary")?.contains(target)
                )
                  return false;
              }
              return (
                animation.playState === "running" &&
                timing?.iterations !== Infinity &&
                timing?.localTime != null &&
                timing.progress != null
              );
            })
            .map((animation) => ({
              target: ((animation.effect as KeyframeEffect).target as Element)
                .className,
              timing: animation.effect?.getComputedTiming().progress,
            })),
        ),
      {
        timeout: 3000,
        intervals: [50, 100, 150],
        message:
          "Las animaciones finitas visibles deben terminar antes de medir el modal",
      },
    )
    .toEqual([]);
}

for (const width of [1440, 390]) {
  test(`Roles y permisos ${width}: secciones, áreas y confirmación explícita`, async ({
    page,
  }) => {
    test.setTimeout(90000);
    const origin = process.env.INC001_BASE_URL!;
    expect(origin).toBe("http://127.0.0.1:15177");
    let readonly = false;
    const previews: AccessProposal[] = [];
    const confirms: (AccessProposal & { plan_hash: string })[] = [];
    const unexpected: string[] = [];
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith("/api/")) return route.continue();
      const path = url.pathname.replace("/api/v1", "");
      const empty = { count: 0, results: [], next: null, previous: null };
      if (path === "/auth/me") return route.fulfill({ json: me });
      if (path === "/auth/activity")
        return route.fulfill({ json: { session: organizationMe.session } });
      if (path === "/auth/csrf")
        return route.fulfill({ json: { csrf_token: "synthetic-roles-only" } });
      if (path === "/masters/home-summary" && request.method() === "GET")
        return route.fulfill({
          json: {
            readable_masters_total: 0,
            drafts: { total: 0, items: [] },
            imports: { total: 0, items: [] },
            recent_versions: { total: 0, items: [] },
          },
        });
      if (path === "/users/access-request-options")
        return route.fulfill({
          json: { can_review_access_requests: false, areas: [] },
        });
      if (path === "/users/summary")
        return route.fulfill({
          json: { total: 2, active: 2, pending: 0, inactive: 0 },
        });
      if (path === "/users")
        return route.fulfill({
          json: { ...empty, count: 2, results: [user, me.user] },
        });
      if (path === `/users/${user.id}`) return route.fulfill({ json: user });
      if (path === `/users/${user.id}/access-management`)
        return route.fulfill({
          json: snapshot(url.searchParams.get("area_id") ?? "area-a", readonly),
        });
      if (
        path === `/users/${user.id}/access-management/preview` &&
        request.method() === "POST"
      ) {
        const proposal = request.postDataJSON() as AccessProposal;
        previews.push(proposal);
        const area =
          "area_id" in proposal
            ? areas.find((item) => item.id === proposal.area_id)!
            : areas[0];
        return route.fulfill({
          json: {
            ...organizationPreview,
            mode: proposal.mode,
            effects: {
              ...organizationPreview.effects,
              primary_area_before: area,
              primary_area_after: area,
              memberships_before: snapshot(area.id, false).memberships,
              memberships_after: user.area_memberships,
              grants_to_add: proposal.permissions,
              grants_to_revoke: [],
            },
          },
        });
      }
      if (
        path === `/users/${user.id}/access-management/confirm` &&
        request.method() === "POST"
      ) {
        confirms.push(request.postDataJSON());
        return route.fulfill({ json: { user, revision: 5 } });
      }
      if (path === "/notifications/changes")
        return route.fulfill({
          json: { cursor: "roles", reset: false, changed: false },
        });
      if (path === "/notifications/events")
        return route.fulfill({
          status: 503,
          json: { code: "service_unavailable" },
        });
      if (["/notifications", "/jobs", "/masters"].includes(path))
        return route.fulfill({ json: { ...empty, unread_count: 0 } });
      unexpected.push(`${request.method()} ${path}`);
      return route.fulfill({
        status: 503,
        json: { code: "service_unavailable" },
      });
    });
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({
      colorScheme: "light",
      reducedMotion: "no-preference",
    });
    await page.goto(`/users/${user.id}?mode=permissions`);
    const dialog = page.getByRole("dialog", {
      name: "Roles y permisos",
      exact: true,
    });
    const module = (name: string) =>
      dialog.locator(".access-permission-module").filter({
        has: page.locator(`:scope > summary[aria-label="${name}"]`),
      });
    const summary = (name: string) => module(name).locator(":scope > summary");
    const resourceSection = (name: string) =>
      module("Maestras")
        .locator("details.access-permission-resource")
        .filter({
          has: page.locator(`:scope > summary[aria-label="${name}"]`),
        });
    const general = dialog.getByRole("checkbox", {
      name: "Seleccionar todos los permisos disponibles",
      exact: true,
    });
    async function openModule(name: string) {
      if ((await module(name).getAttribute("open")) === null)
        await summary(name).click();
      await finishMotion(module(name));
    }
    async function geometry() {
      const animationState = await dialog.evaluate((node) =>
        node.getAnimations({ subtree: true }).map((animation) => {
          const target = (animation.effect as KeyframeEffect | null)?.target;
          return {
            play_state: animation.playState,
            pending: animation.pending,
            target_class: target instanceof Element ? target.className : null,
            visible_rectangles:
              target instanceof Element ? target.getClientRects().length : 0,
            visible:
              target instanceof Element ? target.checkVisibility() : false,
            current_time: animation.currentTime,
            timing: animation.effect?.getComputedTiming(),
          };
        }),
      );
      await test.info().attach("geometry-animation-state", {
        body: JSON.stringify(animationState),
        contentType: "application/json",
      });
      await finishMotion(dialog);
      const box = await dialog.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.height).toBeLessThanOrEqual(901);
      expect(
        await dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(1);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
      ).toBeLessThanOrEqual(1);
    }
    await expect(dialog).toBeVisible();
    await expect(
      dialog.locator(".access-permission-module > summary"),
    ).toHaveCount(4);
    expect(
      await dialog
        .locator(".access-permission-module > summary")
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute("aria-label")),
        ),
    ).toEqual(["Usuarios", "Maestras", "Permisos", "Actividad"]);
    await expect(dialog.locator(".access-permission-module[open]")).toHaveCount(
      0,
    );
    await expect(
      dialog.locator(".access-permission-resource[open]"),
    ).toHaveCount(0);
    await expect(general).toHaveAttribute("aria-checked", "mixed");
    expect(
      await general.evaluate((node: HTMLInputElement) => node.indeterminate),
    ).toBe(true);
    await expect(general).toHaveAccessibleDescription(/Área COM/);
    await expect(summary("Usuarios")).toHaveAccessibleDescription(
      "1 de 2 seleccionados",
    );
    await summary("Usuarios").focus();
    await page.keyboard.press("Enter");
    await expect(module("Usuarios")).toHaveAttribute("open", "");
    await page.keyboard.press("Space");
    await expect(module("Usuarios")).not.toHaveAttribute("open", "");
    await geometry();
    await page.screenshot({
      path: test.info().outputPath(`roles-${width}-light-collapsed.png`),
      animations: "disabled",
    });
    await openModule("Usuarios");
    await module("Usuarios")
      .getByRole("button", { name: "Asignar todos en Usuarios", exact: true })
      .click();
    await expect(
      module("Usuarios").getByRole("button", {
        name: "Todos asignados en Usuarios",
        exact: true,
      }),
    ).toBeDisabled();
    await expect(summary("Usuarios")).toHaveAccessibleDescription(
      "2 de 2 seleccionados",
    );
    await expect(summary("Maestras")).toHaveAccessibleDescription(
      "1 de 4 seleccionados",
    );
    await expect(summary("Permisos")).toHaveAccessibleDescription(
      "0 de 2 seleccionados",
    );
    await expect(summary("Actividad")).toHaveAccessibleDescription(
      "0 de 1 seleccionados",
    );
    const userDelegations = module("Usuarios").getByRole("checkbox", {
      name: "Puede conceder esta acción a otras personas",
      exact: true,
    });
    await expect(userDelegations.nth(0)).toBeChecked();
    await expect(userDelegations.nth(1)).not.toBeChecked();
    await expect(
      module("Usuarios").getByRole("checkbox", {
        name: "Invitar usuarios",
        exact: true,
      }),
    ).toHaveCount(0);
    await summary("Usuarios").click();
    await openModule("Maestras");
    await expect(
      module("Maestras").locator("details.access-permission-resource"),
    ).toHaveCount(2);
    await expect(module("Maestras").locator("details[open]")).toHaveCount(0);
    await module("Maestras").scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath(`roles-${width}-masters-collapsed.png`),
      animations: "disabled",
    });
    await expect(
      resourceSection("Matriz Única").locator(
        ":scope > summary .access-module-count",
      ),
    ).toHaveText("1 de 2");
    await resourceSection("Matriz Única").locator(":scope > summary").focus();
    await page.keyboard.press("Enter");
    await expect(resourceSection("Matriz Única")).toHaveAttribute("open", "");
    await page.keyboard.press("Space");
    await expect(resourceSection("Matriz Única")).not.toHaveAttribute(
      "open",
      "",
    );
    await resourceSection("Matriz Única").locator(":scope > summary").click();
    await finishMotion(resourceSection("Matriz Única"));
    await resourceSection("Matriz Única")
      .getByRole("button", {
        name: "Asignar todos en Matriz Única",
        exact: true,
      })
      .click();
    await expect(
      resourceSection("Matriz Única").getByRole("button", {
        name: "Todos asignados en Matriz Única",
        exact: true,
      }),
    ).toBeDisabled();
    await expect(summary("Maestras")).toHaveAccessibleDescription(
      "2 de 4 seleccionados",
    );
    await expect(
      resourceSection("Maestra Personal").locator(
        ":scope > summary .access-module-count",
      ),
    ).toHaveText("0 de 2");
    await expect(resourceSection("Maestra Personal")).not.toHaveAttribute(
      "open",
      "",
    );
    await module("Maestras")
      .getByRole("button", {
        name: "Asignar a todas las maestras",
        exact: true,
      })
      .click();
    await expect(
      module("Maestras").getByRole("button", {
        name: "Todas las maestras asignadas",
        exact: true,
      }),
    ).toBeDisabled();
    await expect(summary("Maestras")).toHaveAccessibleDescription(
      "4 de 4 seleccionados",
    );
    const matrixGroup = resourceSection("Matriz Única").getByRole("group", {
      name: "Permisos de Matriz Única",
      exact: true,
    });
    await expect(
      matrixGroup.getByRole("checkbox", {
        name: "Puede conceder esta acción a otras personas",
        exact: true,
      }),
    ).toBeChecked();
    await geometry();
    await matrixGroup.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath(`roles-${width}-light-resources.png`),
      animations: "disabled",
    });
    for (const name of ["Permisos", "Actividad"]) {
      await openModule(name);
      await module(name)
        .getByRole("button", { name: `Asignar todos en ${name}`, exact: true })
        .click();
      await expect(
        module(name).getByRole("button", {
          name: `Todos asignados en ${name}`,
          exact: true,
        }),
      ).toBeDisabled();
      await summary(name).click();
    }
    await expect(general).toBeChecked();
    expect(
      await general.evaluate((node: HTMLInputElement) => node.indeterminate),
    ).toBe(false);
    expect(previews).toHaveLength(0);
    expect(confirms).toHaveLength(0);
    await dialog
      .getByRole("button", {
        name: "Revisar cambios de rol y permisos",
        exact: true,
      })
      .click();
    await expect(
      dialog.getByRole("heading", {
        name: "Revisar efectos del cambio",
        exact: true,
      }),
    ).toBeVisible();
    expect(previews).toHaveLength(1);
    const proposal = previews[0];
    expect(proposal.mode).toBe("area_access");
    expect(proposal).toMatchObject({
      area_id: "area-a",
      expected_revision: 4,
      role: "viewer",
    });
    expect(proposal.permissions).toHaveLength(10);
    for (const existing of selected)
      expect(proposal.permissions).toContainEqual(existing);
    expect(
      proposal.permissions
        .filter(
          (entry) =>
            !selected.some(
              (item) =>
                item.capability === entry.capability &&
                item.resource_id === entry.resource_id,
            ),
        )
        .every((entry) => !entry.delegable),
    ).toBe(true);
    const allowed = [
      ...available,
      ...resources.flatMap((item) => item.available_permissions),
      retained,
    ];
    expect(
      proposal.permissions.every((entry) =>
        allowed.some(
          (item) =>
            item.capability === entry.capability &&
            item.resource_id === entry.resource_id,
        ),
      ),
    ).toBe(true);
    expect(confirms).toHaveLength(0);
    await dialog
      .getByRole("button", { name: "Volver a la propuesta", exact: true })
      .click();
    await expect(general).toBeChecked();
    await general.uncheck();
    await expect(general).not.toBeChecked();
    await expect(summary("Usuarios")).toHaveAccessibleDescription(
      "0 de 2 seleccionados",
    );
    await expect(summary("Maestras")).toHaveAccessibleDescription(
      "0 de 4 seleccionados",
    );
    await expect(
      dialog
        .getByRole("region", {
          name: "Resumen de permisos propuestos",
          exact: true,
        })
        .getByRole("definition")
        .first(),
    ).toHaveText("1");
    await general.check();
    await expect(general).toBeChecked();
    expect(previews).toHaveLength(1);
    expect(confirms).toHaveLength(0);
    await dialog
      .getByLabel("Área de roles y permisos", { exact: true })
      .selectOption("area-b");
    await dialog
      .getByRole("button", { name: "Descartar y cambiar de área", exact: true })
      .click();
    await expect(dialog.getByLabel("Rol en STC", { exact: true })).toHaveValue(
      "viewer",
    );
    await expect(dialog.locator(".access-permission-module[open]")).toHaveCount(
      0,
    );
    await expect(summary("Usuarios")).toHaveAccessibleDescription(
      "0 de 1 seleccionados",
    );
    await expect(summary("Maestras")).toHaveAccessibleDescription(
      "0 de 2 seleccionados",
    );
    await expect(general).not.toBeChecked();
    expect(
      await general.evaluate((node: HTMLInputElement) => node.indeterminate),
    ).toBe(false);
    await expect(general).toHaveAccessibleDescription(/Área STC/);
    await general.check();
    await expect(summary("Usuarios")).toHaveAccessibleDescription(
      "1 de 1 seleccionados",
    );
    await expect(summary("Maestras")).toHaveAccessibleDescription(
      "2 de 2 seleccionados",
    );
    await general.uncheck();
    await openModule("Maestras");
    await module("Maestras")
      .getByRole("button", {
        name: "Asignar a todas las maestras",
        exact: true,
      })
      .click();
    await dialog
      .getByRole("button", {
        name: "Revisar cambios de rol y permisos",
        exact: true,
      })
      .click();
    await expect(
      dialog.getByRole("heading", {
        name: "Revisar efectos del cambio",
        exact: true,
      }),
    ).toBeVisible();
    expect(previews).toHaveLength(2);
    expect(previews[1]).toMatchObject({
      area_id: "area-b",
      permissions: [
        option("masters.read", "backs-stc", false),
        option("masters.edit", "backs-stc", false),
      ],
    });
    expect(confirms).toHaveLength(0);
    await dialog
      .getByRole("checkbox", { name: /He revisado el área, el rol/ })
      .check();
    await dialog
      .getByRole("button", { name: "Confirmar rol y permisos", exact: true })
      .click();
    await expect.poll(() => confirms.length).toBe(1);
    expect(confirms[0]).toEqual({
      ...previews[1],
      plan_hash: "plan-sintetico",
    });

    await page.evaluate(() => localStorage.setItem("bigic-theme", "dark"));
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await page.goto(`/users/${user.id}?mode=permissions`);
    await expect(dialog).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await openModule("Maestras");
    await expect(module("Maestras").locator("details[open]")).toHaveCount(0);
    await resourceSection("Matriz Única").locator(":scope > summary").click();
    await finishMotion(resourceSection("Matriz Única"));
    expect(
      await module("Maestras").evaluate(
        (node) =>
          node
            .getAnimations({ subtree: true })
            .filter((animation) => animation.playState === "running").length,
      ),
    ).toBe(0);
    await geometry();
    await module("Maestras").scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath(`roles-${width}-dark-reduced.png`),
      animations: "disabled",
    });
    readonly = true;
    await page.reload();
    await expect(
      dialog.getByText(
        "Solo consulta. No tienes acciones de modificación disponibles.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", {
        name: /Asignar todos en|Todos asignados en|Asignar a todas las maestras|Todas las maestras asignadas/,
      }),
    ).toHaveCount(0);
    await expect(general).toHaveCount(0);
    await openModule("Maestras");
    await resourceSection("Matriz Única").locator(":scope > summary").click();
    await expect(
      resourceSection("Matriz Única").getByRole("checkbox"),
    ).toHaveCount(2);
    for (const checkbox of await module("Maestras").getByRole("checkbox").all())
      await expect(checkbox).toBeDisabled();
    await expect(
      dialog.getByRole("button", { name: /Revisar cambios de/ }),
    ).toHaveCount(0);
    await geometry();
    await page.screenshot({
      path: test.info().outputPath(`roles-${width}-readonly.png`),
      animations: "disabled",
    });
    await dialog
      .getByRole("button", { name: "Cerrar usuario", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    const ownPermissions = page.getByRole("link", {
      name: "Ver mis permisos",
      exact: true,
    });
    await expect(ownPermissions).toBeVisible();
    await ownPermissions.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath(`roles-${width}-self-shortcut.png`),
      animations: "disabled",
    });
    await ownPermissions.click();
    await expect(page).toHaveURL(`${origin}/permissions`);
    await expect(
      page.getByRole("heading", {
        name: "Mis permisos y accesos",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: /Asignar todos|Revisar cambios|Confirmar rol/,
      }),
    ).toHaveCount(0);
    await page.screenshot({
      path: test.info().outputPath(`roles-${width}-self-readonly.png`),
      animations: "disabled",
    });
    expect(previews).toHaveLength(2);
    expect(confirms).toHaveLength(1);
    expect(unexpected).toEqual([]);
  });
}
