import { expect, type Page, type TestInfo } from "@playwright/test";
import { fillSecret, openNavigation, textContrastSample } from "./sensitive";
import { checkIconActions } from "./master-responsibilities";

type Person = {
  id: string;
  email: string;
  password: string;
  display_name: string;
};
type Fixture = {
  run_id: string;
  scopes: string[];
  areas: { id: string; name: string }[];
  team_profiles: Record<string, Person>;
};

// Un recorrido por proyecto: los cuatro roles se comprueban solo en desktop.
export async function usersRoleClosure(
  page: Page,
  info: TestInfo,
  fixture: Fixture,
) {
  const people = fixture.team_profiles;
  const main = page.locator("main#content");
  const jsonGet = async (path: string) => {
    const response = await page.request.get(`/api/v1${path}`);
    expect(response.status(), path).toBe(200);
    return response.json();
  };
  const write = async (path: string, data: object, method = "POST") => {
    const { csrf_token } = await jsonGet("/auth/csrf");
    return page.request.fetch(`/api/v1${path}`, {
      method,
      headers: { "X-CSRFToken": csrf_token },
      data,
    });
  };
  const login = async (key: string) => {
    await page.goto("/login");
    await page.getByLabel("Correo", { exact: true }).fill(people[key].email);
    await fillSecret(
      page.getByLabel("Contraseña", { exact: true }),
      people[key].password,
    );
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Inicio", exact: true }),
    ).toBeVisible();
    const me = await jsonGet("/auth/me");
    expect(me.user.id).toBe(people[key].id);
    const sections = ["profile", "security", "own_permissions"];
    if (["supervisor", "admin"].includes(key)) sections.push("users");
    if (key === "admin") sections.push("activity");
    expect(me.configuration.sections).toEqual(sections);
    const nav = await openNavigation(page);
    for (const [section, name] of [
      ["profile", "Mi perfil"],
      ["security", "Seguridad"],
      ["own_permissions", "Permisos"],
      ["users", "Usuarios"],
      ["activity", "Actividad"],
    ]) {
      await expect(nav.getByRole("link", { name, exact: true })).toHaveCount(
        sections.includes(section) ? 1 : 0,
      );
    }
    // Maestras sigue disponible por su Grant explícito, incluso sin Usuarios.
    expect(
      me.capabilities.some(
        (grant: { capability: string }) => grant.capability === "masters.read",
      ),
    ).toBe(true);
    await page.goto("/");
    return me;
  };
  const logout = async () => {
    const response = await write("/auth/logout", {});
    expect(response.status()).toBe(204);
  };
  const layout = async () => {
    expect(
      await main.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
      "main sin overflow horizontal",
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const chips = main.locator(".users-filter-chips");
    if (await chips.count()) {
      expect(
        await chips.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          return Array.from(element.querySelectorAll("button")).every(
            (chip) => {
              const box = chip.getBoundingClientRect();
              return (
                box.left >= bounds.left &&
                box.right <= bounds.right &&
                box.top >= bounds.top &&
                box.bottom <= bounds.bottom
              );
            },
          );
        }),
        "Chips contenidos en su panel",
      ).toBe(true);
    }
  };
  const capture = async (name: string) => {
    await layout();
    await page.screenshot({
      path: info.outputPath(`${name}.png`),
      animations: "disabled",
    });
  };
  const securitySubmit = async () => {
    const button = main.getByRole("button", {
      name: "Cambiar contraseña",
      exact: true,
    });
    await button.scrollIntoViewIfNeeded();
    await expect(button.locator("svg")).toHaveCount(1);
    const geometry = await button.evaluate((element) => {
      const buttonBox = element.getBoundingClientRect();
      const icon = element.querySelector("svg")!.getBoundingClientRect();
      const textNode = Array.from(element.childNodes).find(
        (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
      )!;
      const range = document.createRange();
      range.selectNode(textNode);
      const text = range.getBoundingClientRect();
      return {
        width: icon.width,
        height: icon.height,
        aligned: Math.abs(icon.y + icon.height / 2 - text.y - text.height / 2),
        contained:
          icon.left >= buttonBox.left &&
          icon.right <= buttonBox.right &&
          icon.top >= buttonBox.top &&
          icon.bottom <= buttonBox.bottom &&
          text.left >= icon.right &&
          text.right <= buttonBox.right &&
          text.top >= buttonBox.top &&
          text.bottom <= buttonBox.bottom,
      };
    });
    for (const dimension of [geometry.width, geometry.height]) {
      expect(
        dimension,
        "Icono submit de Seguridad entre 18 y 20 px",
      ).toBeGreaterThanOrEqual(18);
      expect(dimension).toBeLessThanOrEqual(20);
    }
    expect(geometry.aligned).toBeLessThanOrEqual(2);
    expect(geometry.contained).toBe(true);
  };
  const filter = async (value: string) => {
    await main
      .getByLabel("Buscar nombre o correo", { exact: true })
      .fill(value);
    const response = page.waitForResponse((r) => {
      const url = new URL(r.url());
      return (
        url.pathname === "/api/v1/users" &&
        url.searchParams.get("search") === value
      );
    });
    await main.getByRole("button", { name: "Buscar", exact: true }).click();
    expect((await response).status()).toBe(200);
  };
  if (info.project.name === "desktop") {
    for (const key of ["viewer", "operator"]) {
      const me = await login(key);
      expect(me.configuration.contexts[0].users_scope).toBe("none");
      for (const endpoint of ["/users", "/access-events"]) {
        expect((await page.request.get(`/api/v1${endpoint}`)).status()).toBe(
          403,
        );
      }
      for (const path of ["/users", "/audit"]) {
        await page.goto(path);
        await expect(main.getByRole("table")).toHaveCount(0);
        await expect(main).toContainText(/acceso|permiso|autoriz/i);
      }
      if (key === "viewer") {
        await page.goto("/profile");
        await expect(
          main.getByRole("heading", { name: "Mi perfil", exact: true }),
        ).toBeVisible();
        await expect(
          main.getByLabel("Contraseña actual", { exact: true }),
        ).toHaveCount(0);
        await expect(
          main.getByRole("heading", {
            name: "Mis permisos y accesos",
            exact: true,
          }),
        ).toHaveCount(0);
        await capture("roles-perfil-propio");
        await page.goto("/security");
        await expect(
          main.getByLabel("Contraseña actual", { exact: true }),
        ).toBeVisible();
        await expect(
          main.getByRole("heading", { name: "Sesiones activas", exact: true }),
        ).toBeVisible();
        await securitySubmit();
        await capture("roles-seguridad-propia");
        await page.goto("/permissions");
        await expect(
          main.getByRole("heading", { name: "Mi área y rol", exact: true }),
        ).toBeVisible();
        await expect(main).toContainText(fixture.areas[0].name);
        await expect(main).toContainText("Visor");
        await expect(main.locator("input, select, textarea")).toHaveCount(0);
        await expect(main).toContainText(/solo lectura/i);
        await capture("roles-permisos-propios-visor");
      }
      await logout();
    }
    const me = await login("supervisor");
    expect(me.configuration.contexts[0].users_scope).toBe("team");
    const team = await jsonGet(`/users?search=${fixture.run_id}`);
    expect(team.results.map((user: { id: string }) => user.id).sort()).toEqual(
      [people.viewer.id, people.operator.id].sort(),
    );
    for (const key of ["unassigned", "outsider", "admin"]) {
      const base = `/users/${people[key].id}`;
      expect((await page.request.get(`/api/v1${base}`)).status()).toBe(404);
      expect(
        (
          await write(
            base,
            { first_name: "QA denegado", last_name: "Sin cambio" },
            "PATCH",
          )
        ).status(),
      ).toBe(404);
    }
    expect((await page.request.get("/api/v1/access-events")).status()).toBe(
      403,
    );
    await page.goto("/users");
    await filter(fixture.run_id);
    await expect(main.getByRole("table").locator("tbody tr")).toHaveCount(2);
    await capture("roles-supervisor-equipo");
    await logout();
  }
  await login("admin");
  const outsider = await page.request.get(
    `/api/v1/users/${people.outsider.id}`,
  );
  expect(outsider.status()).toBe(404);
  const perimeter = await jsonGet(`/users?search=qa-team-${fixture.run_id}`);
  expect(
    perimeter.results.map((user: { id: string }) => user.id).sort(),
  ).toEqual(
    ["admin", "supervisor", "viewer", "operator", "unassigned"]
      .map((key) => people[key].id)
      .sort(),
  );
  await page.goto("/users");
  await filter(people.admin.email);
  const ownRow = main.getByRole("table").locator("tbody tr");
  await expect(ownRow).toHaveCount(1);
  await expect(
    ownRow.getByRole("button", { name: /^Permisos de / }),
  ).toHaveCount(0);
  await expect(
    ownRow.getByRole("button", { name: "Mi perfil", exact: true }),
  ).toBeVisible();
  await filter(fixture.run_id);
  const table = main.getByRole("table", {
    name: "Usuarios autorizados",
    exact: true,
  });
  // Las cuentas de directorio previas mantienen paginación y búsqueda larga reales.
  const next = page.waitForResponse((r) => {
    const url = new URL(r.url());
    return (
      url.pathname === "/api/v1/users" && url.searchParams.get("page") === "2"
    );
  });
  await main.getByRole("button", { name: "Siguiente", exact: true }).click();
  expect((await next).status()).toBe(200);
  const chip = main.getByRole("button", {
    name: `Quitar búsqueda aplicada: ${fixture.run_id}`,
    exact: true,
  });
  const widths = info.project.name === "desktop" ? [1440] : [390, 320];
  for (const width of widths) {
    await page.setViewportSize({ width, height: width <= 800 ? 844 : 900 });
    for (const theme of ["light", "dark"]) {
      const toggle = page.getByRole("button", {
        name: theme === "light" ? "Activar tema claro" : "Activar tema oscuro",
        exact: true,
      });
      if (await toggle.isVisible()) await toggle.click();
      await chip.focus();
      await capture(`roles-chip-${width}-${theme}`);
      const row = table.locator("tbody tr").first();
      const buttons = row.locator('[data-label="Acciones"] button');
      await expect(buttons).toHaveCount(3);
      await expect(row.getByRole("button", { name: /^Editar/ })).toHaveCount(0);
      for (const control of await buttons.all()) {
        await control.scrollIntoViewIfNeeded();
        await expect(control.locator("svg")).toBeVisible();
        await control.evaluate(async (element) => {
          void getComputedStyle(element).backgroundColor;
          await Promise.all(
            element
              .getAnimations()
              .map((animation) => animation.finished.catch(() => {})),
          );
        });
        expect(await textContrastSample(control)).toBeGreaterThanOrEqual(4.5);
      }
      await checkIconActions(page, buttons);
      await expect(
        main.getByRole("list", { name: "Leyenda de acciones", exact: true }),
      ).toBeVisible();
      const boxes = await buttons.evaluateAll((elements) =>
        elements.map((element) => {
          const box = element.getBoundingClientRect();
          return { x: box.x, y: box.y, width: box.width };
        }),
      );
      for (let index = 1; index < boxes.length; index++) {
        expect(Math.abs(boxes[index].y - boxes[0].y)).toBeLessThanOrEqual(2);
        expect(boxes[index].x).toBeGreaterThanOrEqual(
          boxes[index - 1].x + boxes[index - 1].width,
        );
      }
      await capture(`roles-tabla-${width}-${theme}`);
      await row.getByRole("button", { name: /^Ver detalle de / }).click();
      const detail = page.getByRole("dialog", {
        name: "Detalle de usuario",
        exact: true,
      });
      await expect(detail).toBeVisible();
      await expect(
        detail.getByRole("button", {
          name: "Ayuda sobre roles y permisos",
          exact: true,
        }),
      ).toHaveCount(0);
      for (const name of ["Editar datos personales", "Gestionar área y rol"]) {
        await expect(
          detail.getByRole("button", { name, exact: true }).locator("svg"),
        ).toBeVisible();
      }
      await expect(detail.locator(".modal-footer button")).toBeInViewport();
      await capture(`roles-detalle-${width}-${theme}`);
      await detail
        .getByRole("button", { name: "Gestionar área y rol", exact: true })
        .click();
      const edit = page.getByRole("dialog", {
        name: "Editar usuario",
        exact: true,
      });
      await expect(
        edit.getByLabel("Área principal", { exact: true }),
      ).toBeVisible();
      await expect(edit.getByRole("checkbox")).toHaveCount(0);
      await capture(`roles-editar-area-rol-${width}-${theme}`);
      await page.keyboard.press("Escape");
      await expect(edit).not.toBeVisible();
      await row.getByRole("button", { name: /^Permisos de / }).click();
      const permissions = page.getByRole("dialog", {
        name: "Roles y permisos",
        exact: true,
      });
      await expect(
        permissions.getByRole("heading", {
          name: "Permisos por módulo",
          exact: true,
        }),
      ).toBeVisible();
      await expect(permissions.getByRole("combobox")).toHaveCount(0);
      await expect(permissions.getByRole("textbox")).toHaveCount(0);
      await expect(
        permissions.locator(".account-modal-tools > span"),
      ).toContainText(/Permisos asignados a esta persona/i);
      await expect(
        permissions.locator(".account-modal-tools > span"),
      ).not.toContainText(/Permisos efectivos/i);
      await expect(permissions.getByRole("checkbox")).not.toHaveCount(0);
      await capture(`roles-checklist-${width}-${theme}`);
      const help = permissions.getByRole("button", {
        name: "Ayuda sobre roles y permisos",
        exact: true,
      });
      await help.click();
      const child = page.getByRole("dialog", {
        name: "Roles, permisos y responsabilidades",
        exact: true,
      });
      await expect(child).toBeVisible();
      await expect(child).not.toContainText(
        /gestión por equipos queda pendiente/i,
      );
      const supervisorHelp = child.locator(".access-help-roles > div").filter({
        hasText: "Supervisor",
      });
      await expect(supervisorHelp).toContainText(/asignad/i);
      await expect(supervisorHelp).toContainText(/permiso/i);
      await capture(`roles-ayuda-${width}-${theme}`);
      await page.keyboard.press("Escape");
      await expect(child).not.toBeVisible();
      await expect(permissions).toBeVisible();
      await expect(help).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(permissions).not.toBeVisible();
    }
  }
  await main.getByLabel("Estado", { exact: true }).selectOption("active");
  await filter(fixture.run_id);
  await main
    .getByLabel("Buscar nombre o correo", { exact: true })
    .fill("QA borrador no aplicado");
  await layout();
  const cleared = page.waitForResponse((r) => {
    const url = new URL(r.url());
    return (
      url.pathname === "/api/v1/users" &&
      !url.searchParams.get("search") &&
      url.searchParams.get("page") === "1" &&
      url.searchParams.get("status") === "active"
    );
  });
  await chip.click();
  expect((await cleared).status()).toBe(200);
  await expect(
    main.getByLabel("Buscar nombre o correo", { exact: true }),
  ).toHaveValue("");
  await expect(main.getByLabel("Estado", { exact: true })).toHaveValue(
    "active",
  );
  await capture("roles-chip-retirado");
  await main.getByLabel("Estado", { exact: true }).selectOption("");

  // CAS de asignación y cierre histórico una sola vez, sin repetirlo en móvil.
  if (info.project.name === "desktop") {
    const path = `/users/${people.unassigned.id}/team-assignment`;
    const before = await jsonGet(path);
    expect(before.current_assignment).toBeNull();
    const request = {
      expected_revision: before.revision,
      supervisor_id: people.supervisor.id,
    };
    const assigned = await write(path, request);
    expect(assigned.status()).toBe(200);
    expect((await assigned.json()).current_assignment.supervisor_id).toBe(
      people.supervisor.id,
    );
    expect((await write(path, request)).status()).toBe(409);
    const current = await jsonGet(path);
    const removed = await write(path, {
      expected_revision: current.revision,
      supervisor_id: null,
    });
    expect(removed.status()).toBe(200);
    expect((await removed.json()).current_assignment).toBeNull();
    // Cambiar a un rol incompatible cierra el equipo y restaurar no lo revive.
    for (const role of ["supervisor", "operator"]) {
      const base = `/users/${people.operator.id}`;
      const state = await jsonGet(`${base}/access-management`);
      const proposal = {
        expected_revision: state.revision,
        area_id: fixture.areas[0].id,
        role,
        reason: "QA cierre histórico de equipo, cohorte propia",
        permissions: state.permissions
          .filter(
            (grant: { scope_id: string }) =>
              grant.scope_id === fixture.scopes[0],
          )
          .map(
            ({
              capability,
              resource_id,
              delegable,
            }: {
              capability: string;
              resource_id: string | null;
              delegable: boolean;
            }) => ({ capability, resource_id, delegable }),
          ),
      };
      const response = await write(
        `${base}/access-management/preview`,
        proposal,
      );
      expect(response.status()).toBe(200);
      const preview = await response.json();
      expect(preview.can_confirm).toBe(true);
      const confirmed = await write(`${base}/access-management/confirm`, {
        ...proposal,
        plan_hash: preview.plan_hash,
      });
      expect(confirmed.status()).toBe(200);
      expect(
        (await jsonGet(`${base}/team-assignment`)).current_assignment,
      ).toBeNull();
    }
  }

  await filter(people.unassigned.email);
  const targetRow = table
    .locator("tbody tr")
    .filter({ hasText: people.unassigned.email });
  await targetRow.getByRole("button", { name: /^Permisos de / }).click();
  const permissions = page.getByRole("dialog", {
    name: "Roles y permisos",
    exact: true,
  });
  const choice = permissions.getByRole("checkbox", {
    name: "Edición de maestra",
    exact: true,
  });
  await choice.check();
  const previewResponse = page.waitForResponse(
    (r) =>
      r
        .url()
        .endsWith(`/users/${people.unassigned.id}/access-management/preview`) &&
      r.request().method() === "POST",
  );
  await permissions
    .getByRole("button", { name: "Revisar cambios de permisos", exact: true })
    .click();
  expect((await previewResponse).status()).toBe(200);
  await expect(
    permissions.getByRole("heading", {
      name: "Revisar efectos del cambio",
      exact: true,
    }),
  ).toBeVisible();
  await permissions.getByRole("checkbox").check();
  const confirmation = page.waitForResponse(
    (r) =>
      r
        .url()
        .endsWith(`/users/${people.unassigned.id}/access-management/confirm`) &&
      r.request().method() === "POST",
  );
  await permissions
    .getByRole("button", { name: "Confirmar permisos", exact: true })
    .click();
  expect((await confirmation).status()).toBe(200);
  await expect(choice).toBeChecked();
  await capture("roles-permisos-confirmados");
  await page.keyboard.press("Escape");
  await targetRow.getByRole("button", { name: /^Eliminar a / }).click();
  const archive = page.getByRole("dialog", {
    name: "Eliminar usuario",
    exact: true,
  });
  await expect(archive.getByRole("textbox")).toHaveCount(0);
  await expect(archive).toContainText("historial");
  await archive
    .getByRole("button", { name: "Cancelar eliminación", exact: true })
    .click();
  expect(
    (await jsonGet(`/users/${people.unassigned.id}`)).archived_at,
  ).toBeNull();
  await page.keyboard.press("Escape");
  await targetRow.getByRole("button", { name: /^Eliminar a / }).click();
  await archive.getByRole("checkbox").check();
  const archived = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/users/${people.unassigned.id}/archive`) &&
      r.request().method() === "POST",
  );
  await archive
    .getByRole("button", { name: "Eliminar usuario", exact: true })
    .click();
  expect((await archived).status()).toBe(200);
  await expect(page.getByRole("dialog")).toContainText(
    "Usuario retirado del directorio habitual. El historial se conserva.",
  );
  await page.keyboard.press("Escape");
  await expect(targetRow).toHaveCount(0);
  await main
    .getByLabel("Mostrar usuarios", { exact: true })
    .selectOption("only");
  await expect(targetRow).toHaveCount(1);
  await expect(targetRow).toContainText("Archivado");
  expect(
    (await jsonGet(`/users/${people.unassigned.id}`)).archived_at,
  ).toBeTruthy();
  await capture("roles-archivo-historial");
  if (info.project.name === "mobile") {
    await page.goto("/security");
    await expect(
      main.getByLabel("Contraseña actual", { exact: true }),
    ).toBeVisible();
    for (const width of widths) {
      await page.setViewportSize({ width, height: 844 });
      for (const theme of ["light", "dark"]) {
        const toggle = page.getByRole("button", {
          name:
            theme === "light" ? "Activar tema claro" : "Activar tema oscuro",
          exact: true,
        });
        if (await toggle.isVisible()) await toggle.click();
        await securitySubmit();
        await capture(`roles-seguridad-${width}-${theme}`);
      }
    }
  }
}
