import {
  test,
  expect,
  type Page,
  type Route,
  type Locator,
  type BrowserContext,
} from "@playwright/test";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  assertBrowserContract,
  assertBrowserFixtureLocation,
} from "../isolated-browser-context";
import { fillSecret, openUserMenu } from "../sensitive";

function incrementFixture() {
  expect(process.env.INC001_QA_INCREMENT).toBe("20261021-110");
  const file = process.env.INC001_FIXTURES || "";
  assertBrowserFixtureLocation(file);
  expect(process.env.INC001_MAILPIT_URL || "").toBe("");
  assertBrowserContract(
    "a71c3306ede32385a70bb2ab5dce219a046092f355d532daa1c85cc664c678e7",
  );
  return JSON.parse(readFileSync(file, "utf8"));
}
const sessionPairFirst =
  "Incremento110 conflicto API referencia local sin efectos";
const sessionPairSecond =
  "Incremento110 conflicto UI preserva buffer y restaura foco movil";
let pairLoginAttempted = false;
let pairSession:
  | { actorId: string; cookies: Awaited<ReturnType<BrowserContext["cookies"]>> }
  | undefined;

async function verifyOwnerSession(page: Page, actorId: string) {
  const response = await page.request.get("/api/v1/auth/me");
  expect(
    response.status(),
    "Invalid shared session: no fallback login permitted",
  ).toBe(200);
  expect((await response.json()).user.id).toBe(actorId);
}

async function loginOwner(page: Page, fixture: any) {
  const mode = process.env.INC001_OWNER_SESSION_MODE;
  expect([undefined, "approved-two-case-memory"]).toContain(mode);
  if (mode === "approved-two-case-memory") {
    expect(test.info().project.name).toBe("desktop");
    expect(test.info().config.workers).toBe(1);
    expect(test.info().project.retries).toBe(0);
    expect(test.info().config.maxFailures).toBe(1);
    expect([sessionPairFirst, sessionPairSecond]).toContain(test.info().title);
    if (test.info().title === sessionPairSecond) {
      expect(
        pairSession,
        "No memory session: do not perform a second login",
      ).toBeDefined();
      expect(pairSession!.actorId).toBe(fixture.profiles.master_owner.id);
      await page.context().addCookies(pairSession!.cookies);
      await verifyOwnerSession(page, fixture.profiles.master_owner.id);
      await page.goto("/");
      await expect(
        page.getByRole("heading", { name: "Inicio", exact: true }),
      ).toBeVisible();
      await test.info().attach("owner-session-mode", {
        body: JSON.stringify({
          mode,
          loginCountInWorker: 1,
          reused: true,
          actorVerifiedByServer: true,
        }),
        contentType: "application/json",
      });
      return;
    }
    expect(
      pairLoginAttempted,
      "Only one UI login is authorized for this pair",
    ).toBe(false);
    pairLoginAttempted = true;
  }
  await page.goto("/login");
  await page
    .getByLabel("Correo", { exact: true })
    .fill(fixture.profiles.master_owner.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    fixture.profiles.master_owner.password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
  if (mode === "approved-two-case-memory") {
    await verifyOwnerSession(page, fixture.profiles.master_owner.id);
    pairSession = {
      actorId: fixture.profiles.master_owner.id,
      cookies: await page.context().cookies(process.env.INC001_BASE_URL!),
    };
    await test.info().attach("owner-session-mode", {
      body: JSON.stringify({
        mode,
        loginCountInWorker: 1,
        reused: false,
        actorVerifiedByServer: true,
      }),
      contentType: "application/json",
    });
  }
}

async function assertSvg18(control: Locator) {
  const svg = control.locator("svg").first();
  await expect(svg).toHaveAttribute("width", "18");
  await expect(svg).toHaveAttribute("height", "18");
  const box = await svg.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeCloseTo(18, 1);
  expect(box!.height).toBeCloseTo(18, 1);
  return { width: box!.width, height: box!.height };
}

test("Incremento110 Mis operaciones recarga sin reencolar", async ({
  page,
}, info) => {
  const fixture = incrementFixture();
  await loginOwner(page, fixture);
  const request = page.context().request;
  const beforeResponse = await request.get("/api/v1/jobs");
  expect(beforeResponse.status()).toBe(200);
  const before = await beforeResponse.json();
  const writes: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      request.method() !== "GET" &&
      (path === "/api/v1/jobs" || /\/jobs(?:\/|$)/.test(path))
    )
      writes.push(path);
  });
  const menu = await openUserMenu(page);
  const work = menu.locator("details.user-work");
  if ((await work.getAttribute("open")) === null)
    await work.locator("summary").click();
  await menu
    .getByRole("link", { name: "Mis operaciones", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Mis operaciones", exact: true }),
  ).toBeVisible();
  const destination = page.url();
  expect(new URL(destination).origin).toBe(process.env.INC001_BASE_URL);
  expect(new URL(destination).pathname).toBe("/operations");
  const filtered = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/jobs" &&
      new URL(response.url()).searchParams.get("kind") === "export" &&
      response.status() === 200,
  );
  await page
    .getByRole("combobox", { name: "Tipo de operación", exact: true })
    .selectOption("export");
  expect((await filtered).status()).toBe(200);
  const statusFiltered = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/jobs" &&
      new URL(response.url()).searchParams.get("status") === "succeeded" &&
      response.status() === 200,
  );
  await page
    .getByRole("combobox", { name: "Estado de operación", exact: true })
    .selectOption("succeeded");
  expect((await statusFiltered).status()).toBe(200);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Mis operaciones", exact: true }),
  ).toBeVisible();
  const afterResponse = await request.get("/api/v1/jobs");
  expect(afterResponse.status()).toBe(200);
  const after = await afterResponse.json();
  expect(after.count).toBe(before.count);
  expect(after.results.map((item: any) => item.job.id)).toEqual(
    before.results.map((item: any) => item.job.id),
  );
  expect(writes).toEqual([]);
  const refreshControl = page.getByRole("button", {
    name: "Actualizar operaciones",
    exact: true,
  });
  const refreshIcon = await assertSvg18(refreshControl);
  const refreshBounds = (await refreshControl.boundingBox())!;
  const kindBounds = (await page
    .getByRole("combobox", { name: "Tipo de operación", exact: true })
    .boundingBox())!;
  const statusBounds = (await page
    .getByRole("combobox", { name: "Estado de operación", exact: true })
    .boundingBox())!;
  expect(refreshBounds.height).toBeGreaterThanOrEqual(44);
  expect(refreshBounds.height).toBeLessThanOrEqual(48);
  const bottomDeltaKind = Math.abs(
    refreshBounds.y + refreshBounds.height - kindBounds.y - kindBounds.height,
  );
  const bottomDeltaStatus = Math.abs(
    refreshBounds.y +
      refreshBounds.height -
      statusBounds.y -
      statusBounds.height,
  );
  expect(bottomDeltaKind).toBeLessThanOrEqual(2);
  expect(bottomDeltaStatus).toBeLessThanOrEqual(2);
  await page.screenshot({
    path: info.outputPath("operaciones-desktop-recarga.png"),
  });
  const continuation = page
    .getByRole("link", { name: "Continuar en el documento", exact: true })
    .first();
  await expect(continuation).toBeVisible();
  const continueIcon = await assertSvg18(continuation);
  const target = await continuation.getAttribute("href");
  expect(target).toMatch(/^\/masters\//);
  await continuation.click();
  await expect(page).toHaveURL(
    new RegExp(target!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  );
  expect(writes).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await info.attach("mis-operaciones-resumen", {
    body: JSON.stringify({
      count: after.count,
      reenqueue: writes.length,
      reload: true,
      svg18: { refreshIcon, continueIcon },
      updateControl: {
        height: refreshBounds.height,
        bottomDeltaKind,
        bottomDeltaStatus,
        gapAfterStatus: refreshBounds.x - statusBounds.x - statusBounds.width,
      },
    }),
    contentType: "application/json",
  });
});

test("Incremento110 conflicto API referencia local sin efectos", async ({
  page,
}) => {
  const fixture = incrementFixture();
  await loginOwner(page, fixture);
  const request = page.context().request;
  const root = `/api/v1/masters/${fixture.operational_masters.matriz_unica.id}`;
  const draftsResponse = await request.get(`${root}/drafts`);
  expect(draftsResponse.status()).toBe(200);
  const drafts = (await draftsResponse.json()).results;
  const selected = drafts.find((draft: any) => draft.status === "draft");
  expect(
    selected,
    "Existing synthetic draft required; no new fixtures are created by this case",
  ).toBeTruthy();
  const path = `${root}/drafts/${selected.id}`;
  const draft = await (await request.get(path)).json();
  const rows = await (await request.get(`${path}/rows`)).json();
  const versions = await (await request.get(`${root}/versions`)).json();
  const field = draft.schema.fields.find((field: any) => !field.retired);
  const csrf = (await page.context().cookies()).find(
    (cookie) => cookie.name === "tfm_csrftoken",
  )!.value;
  const response = await request.post(`${root}/conflicts/preview`, {
    headers: { "X-CSRFToken": csrf },
    data: {
      context: {
        kind: "draft",
        draft_id: draft.id,
        base_revision: draft.revision,
      },
      changes: [
        {
          row_id: randomUUID(),
          action: "create",
          cells: [
            { field_id: field.id, base: null, proposed: "QA reference only" },
          ],
        },
      ],
    },
  });
  expect(response.status()).toBe(200);
  const contrast = await response.json();
  expect(contrast.base_source).toBe("client_supplied_reference");
  expect(contrast.current_revision).toBe(draft.revision);
  expect(contrast.rows[0].state).toBe("new");
  expect(contrast.rows[0].cells[0].proposed).toBe("QA reference only");
  expect(await (await request.get(path)).json()).toEqual(draft);
  expect(await (await request.get(`${path}/rows`)).json()).toEqual(rows);
  expect(await (await request.get(`${root}/versions`)).json()).toEqual(
    versions,
  );
});

async function csrf(page: Page) {
  return {
    "X-CSRFToken": (await page.context().cookies()).find(
      (cookie) => cookie.name === "tfm_csrftoken",
    )!.value,
  };
}

// Fault injection at the request boundary: the real server decides csrf_failed.
// Poison all writes until removal, so an erroneous automatic retry cannot commit.
async function poisonWriteCsrf(page: Page, pattern: string) {
  let attempts = 0;
  const handler = async (route: Route) => {
    if (["POST", "PATCH"].includes(route.request().method())) {
      attempts++;
      await route.continue({
        headers: {
          ...(await route.request().allHeaders()),
          "x-csrftoken": "qa-invalid-csrf",
        },
      });
    } else await route.continue();
  };
  await page.route(pattern, handler);
  return {
    attempts: () => attempts,
    remove: () => page.unroute(pattern, handler),
  };
}
async function draftForUI(page: Page, fixture: any) {
  const master = fixture.operational_masters.backs_agrupados;
  const root = `/api/v1/masters/${master.id}`;
  const record = await (await page.request.get(root)).json();
  const versions = await (await page.request.get(`${root}/versions`)).json();
  const response = await page.request.post(`${root}/drafts`, {
    headers: await csrf(page),
    data: { expected_revision: record.revision, period: "2026-10" },
  });
  expect(response.status()).toBe(201);
  return { master, root, draft: await response.json(), versions };
}

test("Incremento110 preferencias grupos CAS y contador de avisos", async ({
  page,
}, info) => {
  const fixture = incrementFixture();
  await loginOwner(page, fixture);
  const request = page.request;
  const headers = await csrf(page);
  let initial = await (
    await request.get("/api/v1/notifications/preferences")
  ).json();
  const originalPreferences = initial.preferences;
  if (!initial.preferences.profile_updates || !initial.preferences.grouping) {
    const enabled = await request.patch("/api/v1/notifications/preferences", {
      headers,
      data: {
        expected_revision: initial.revision,
        preferences: {
          ...initial.preferences,
          profile_updates: true,
          grouping: true,
        },
      },
    });
    expect(enabled.status()).toBe(200);
    initial = await enabled.json();
  }
  for (let index = 0; index < 2; index++) {
    expect(
      (
        await request.patch("/api/v1/profile", {
          headers,
          data: { job_title: `QA agrupacion ${randomUUID()}` },
        })
      ).status(),
    ).toBe(200);
  }
  await expect
    .poll(
      async () => {
        const response = await request.get(
          "/api/v1/notifications/groups?read_status=all",
        );
        expect(response.status()).toBe(200);
        return (await response.json()).results.some(
          (group: any) => group.kind === "profile.updated" && group.count >= 2,
        );
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  const historyBefore = await (
    await request.get("/api/v1/notifications?read_status=all")
  ).json();
  await page.reload();
  const bell = page.getByRole("button", {
    name: "Notificaciones",
    exact: true,
  });
  await bell.click();
  const inbox = page.getByRole("dialog", {
    name: "Notificaciones",
    exact: true,
  });
  await inbox
    .locator("summary")
    .filter({ hasText: "Preferencias de notificaciones" })
    .click();
  const preferencesIcon = await assertSvg18(
    inbox
      .locator("summary")
      .filter({ hasText: "Preferencias de notificaciones" }),
  );
  const grouping = inbox.getByRole("checkbox", {
    name: "Agrupar avisos por maestra y periodo",
    exact: true,
  });
  await expect(grouping).toBeEnabled();
  const dirtyValue = !initial.preferences.grouping;
  await grouping.setChecked(dirtyValue);
  const fault = await poisonWriteCsrf(
    page,
    "**/api/v1/notifications/preferences",
  );
  const csrfRejected = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        "/api/v1/notifications/preferences" &&
      response.request().method() === "PATCH" &&
      response.status() === 403,
  );
  await inbox
    .getByRole("button", { name: "Guardar preferencias", exact: true })
    .click();
  expect((await (await csrfRejected).json()).code).toBe("csrf_failed");
  await expect(inbox.getByRole("alert")).toBeVisible();
  await expect(grouping).toBeChecked({ checked: dirtyValue });
  await page.screenshot({
    path: info.outputPath("preferencias-desktop-csrf-conservado.png"),
  });
  await page.waitForTimeout(350);
  expect(fault.attempts()).toBe(1);
  await fault.remove();
  const unchanged = await (
    await request.get("/api/v1/notifications/preferences")
  ).json();
  expect(unchanged.revision).toBe(initial.revision);
  expect(unchanged.preferences).toEqual(initial.preferences);
  expect((await request.get("/api/v1/auth/csrf")).status()).toBe(200);
  // Simulated transient response, distinct from the genuine CSRF rejection.
  let unavailableAttempts = 0;
  await page.route("**/api/v1/notifications/preferences", async (route) => {
    if (route.request().method() === "PATCH") {
      unavailableAttempts++;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ code: "service_unavailable" }),
      });
    } else await route.continue();
  });
  const unavailable = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        "/api/v1/notifications/preferences" &&
      response.request().method() === "PATCH" &&
      response.status() === 503,
  );
  await inbox
    .getByRole("button", { name: "Guardar preferencias", exact: true })
    .click();
  await unavailable;
  await expect(grouping).toBeChecked({ checked: dirtyValue });
  await expect(inbox.getByRole("alert")).toBeVisible();
  await page.waitForTimeout(350);
  expect(unavailableAttempts).toBe(1);
  await page.unroute("**/api/v1/notifications/preferences");
  expect(
    (
      await request.patch("/api/v1/notifications/preferences", {
        data: {
          expected_revision: initial.revision,
          preferences: initial.preferences,
        },
      })
    ).status(),
  ).toBe(403);
  const external = await request.patch("/api/v1/notifications/preferences", {
    headers,
    data: {
      expected_revision: initial.revision,
      preferences: {
        ...initial.preferences,
        grouping: !initial.preferences.grouping,
      },
    },
  });
  expect(external.status()).toBe(200);
  const conflict = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        "/api/v1/notifications/preferences" &&
      response.request().method() === "PATCH",
  );
  await inbox
    .getByRole("button", { name: "Guardar preferencias", exact: true })
    .click();
  expect((await conflict).status()).toBe(409);
  await expect(inbox.getByRole("alert")).toBeVisible();
  await expect(grouping).toBeChecked({ checked: dirtyValue });
  await inbox
    .getByRole("button", { name: "Descartar y actualizar", exact: true })
    .click();
  await expect(grouping).toBeChecked({
    checked: !initial.preferences.grouping,
  });
  await grouping.setChecked(initial.preferences.grouping);
  const saved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        "/api/v1/notifications/preferences" &&
      response.request().method() === "PATCH" &&
      response.status() === 200,
  );
  await inbox
    .getByRole("button", { name: "Guardar preferencias", exact: true })
    .click();
  await saved;
  const preferences = await (
    await request.get("/api/v1/notifications/preferences")
  ).json();
  expect(preferences.security_in_app).toBe(true);
  expect(preferences.operational_email).toBe(false);
  const groups = await (
    await request.get("/api/v1/notifications/groups?read_status=all")
  ).json();
  const historyAfter = await (
    await request.get("/api/v1/notifications?read_status=all")
  ).json();
  expect(historyAfter).toEqual(historyBefore);
  expect(groups.unread_count).toBe(historyAfter.unread_count);
  await expect(bell.locator(".notifications-count")).toHaveText(
    String(historyAfter.unread_count),
  );
  expect(groups.results.some((group: any) => group.count > 1)).toBe(true);
  expect(
    (
      await request.patch("/api/v1/notifications/preferences", {
        headers,
        data: {
          expected_revision: preferences.revision,
          preferences: originalPreferences,
        },
      })
    ).status(),
  ).toBe(200);
  await grouping.setChecked(!(await grouping.isChecked()));
  // Simulated authority loss on save and re-read; never mutate actual grants.
  await page.route("**/api/v1/notifications/preferences", (route) =>
    route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ code: "permission_denied" }),
    }),
  );
  await inbox
    .getByRole("button", { name: "Guardar preferencias", exact: true })
    .click();
  await expect(grouping).toHaveCount(0);
  await page.unroute("**/api/v1/notifications/preferences");
  expect(
    (await (await request.get("/api/v1/notifications/preferences")).json())
      .preferences,
  ).toEqual(originalPreferences);
  await info.attach("preferences-fault-modes", {
    body: JSON.stringify({
      realBackendCsrf403: true,
      svg18: preferencesIcon,
      simulatedResponses: [503, 403],
      actualGrantsChanged: false,
    }),
    contentType: "application/json",
  });
});

test("Incremento110 conflicto UI preserva buffer y restaura foco movil", async ({
  page,
}, info) => {
  const fixture = incrementFixture();
  await page.setViewportSize({ width: 320, height: 844 });
  await loginOwner(page, fixture);
  const { master, root, draft, versions } = await draftForUI(page, fixture);
  const ids = Object.fromEntries(
    draft.schema.fields.map((field: any) => [field.source_name, field.id]),
  );
  const added = await page.request.post(`${root}/drafts/${draft.id}/rows`, {
    headers: await csrf(page),
    data: {
      expected_revision: draft.revision,
      values: {
        [ids.Back_Office_BA]: `QA key ${randomUUID()}`,
        [ids.Nota_QA]: "QA base",
        [ids.Item]: "001",
      },
    },
  });
  expect(added.status()).toBe(201);
  const accepted = await added.json();
  await page.goto(`/masters/${master.id}/drafts/${draft.id}`);
  const cell = page.getByRole("button", { name: /^Nota_QA, fila 1:/ });
  await cell.click();
  await cell.press("F2");
  const input = page.getByRole("textbox", {
    name: "Valor de Nota_QA",
    exact: true,
  });
  const local = `QA local ${randomUUID()}`;
  const remote = `QA remoto ${randomUUID()}`;
  await input.fill(local);
  await input.press("Enter");
  const rows = await (
    await page.request.get(`${root}/drafts/${draft.id}/rows`)
  ).json();
  const changed = await page.request.patch(
    `${root}/drafts/${draft.id}/rows/${rows.results[0].id}`,
    {
      headers: await csrf(page),
      data: {
        expected_revision: accepted.draft_revision,
        values: { [ids.Nota_QA]: remote },
      },
    },
  );
  expect(changed.status()).toBe(200);
  const rejected = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/rows/batch"),
  );
  await page
    .getByRole("button", { name: "Guardar cambios", exact: true })
    .click();
  expect((await rejected).status()).toBe(409);
  const before = await (
    await page.request.get(`${root}/drafts/${draft.id}/rows`)
  ).json();
  const compare = page.getByRole("button", {
    name: "Comparar con servidor",
    exact: true,
  });
  const csrfFault = await poisonWriteCsrf(page, "**/conflicts/preview");
  const csrfRejected = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith("/conflicts/preview") &&
      response.status() === 403,
  );
  await compare.click();
  const dialog = page.getByRole("dialog", {
    name: "Comparación del conflicto",
    exact: true,
  });
  expect((await (await csrfRejected).json()).code).toBe("csrf_failed");
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(cell).toContainText(local);
  await page.waitForTimeout(350);
  expect(csrfFault.attempts()).toBe(1);
  await csrfFault.remove();
  expect((await page.request.get("/api/v1/auth/csrf")).status()).toBe(200);
  const retried = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith("/conflicts/preview") &&
      response.status() === 200,
  );
  await dialog
    .getByRole("button", { name: "Reintentar comparación", exact: true })
    .click();
  await retried;
  await expect(
    dialog.getByRole("cell", { name: local, exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("cell", {
      name: `Cambió en servidor · ${remote}`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("columnheader", { name: "Referencia local", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: info.outputPath("conflicto-movil-contraste.png"),
  });
  await dialog.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(compare).toBeFocused();
  await expect(cell).toContainText(local);
  // Response simulations, unlike the genuine backend csrf_failed above.
  for (const [status, code] of [
    [409, "conflict"],
    [503, "service_unavailable"],
  ] as const) {
    let simulated = 0;
    await page.route("**/conflicts/preview", async (route) => {
      simulated++;
      await route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify({ code }),
      });
    });
    await compare.click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(cell).toContainText(local);
    await expect(
      page.getByRole("region", { name: "Hoja de datos", exact: true }),
    ).toBeVisible();
    await page.waitForTimeout(350);
    expect(simulated).toBe(1);
    await dialog.press("Escape");
    await page.unroute("**/conflicts/preview");
  }
  expect(
    await (await page.request.get(`${root}/drafts/${draft.id}/rows`)).json(),
  ).toEqual(before);
  expect(await (await page.request.get(`${root}/versions`)).json()).toEqual(
    versions,
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  // Explicit response simulation: no actual grants are changed.
  await page.route("**/conflicts/preview", (route) =>
    route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ code: "permission_denied" }),
    }),
  );
  await compare.click();
  await expect(
    page.getByRole("region", { name: "Hoja de datos", exact: true }),
  ).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(local, { exact: true })).toHaveCount(0);
  await page.unroute("**/conflicts/preview");
});

test("Incremento110 observacion oculta navega celda y descarga informe", async ({
  page,
}, info) => {
  test.setTimeout(70_000);
  const fixture = incrementFixture();
  await loginOwner(page, fixture);
  const { master, root, draft, versions } = await draftForUI(page, fixture);
  const content = [
    "Back_Office_BA,Periodo,Nota_QA,Item",
    ...Array.from(
      { length: 55 },
      (_, index) =>
        `QA-${String(index).padStart(3, "0")},202610,QA nota,${index === 54 ? "" : "001"}`,
    ),
  ].join("\r\n");
  const response = await page.request.post(
    `${root}/drafts/${draft.id}/imports`,
    {
      headers: await csrf(page),
      multipart: {
        expected_revision: String(draft.revision),
        mode: "replace",
        file: {
          name: "qa-observacion.csv",
          mimeType: "text/csv",
          buffer: Buffer.from(content),
        },
      },
    },
  );
  expect(response.status()).toBe(201);
  const preview = await response.json();
  await page.goto(
    `/masters/${master.id}/drafts/${draft.id}/imports/${preview.id}`,
  );
  const documentOptions = page.locator("details.master-document-options");
  if ((await documentOptions.getAttribute("open")) === null) {
    await documentOptions.locator(":scope > summary").click();
  }
  await page
    .getByRole("combobox", { name: "Diagnósticos de las filas", exact: true })
    .selectOption("warning");
  const filtered = page.waitForResponse(
    (response) =>
      /\/imports\/[^/]+\/rows/.test(new URL(response.url()).pathname) &&
      response.status() === 200,
  );
  await page
    .getByRole("button", { name: "Aplicar diagnóstico", exact: true })
    .click();
  await filtered;
  await expect(
    page.getByRole("button", { name: /^Item, fila 55:/ }),
  ).toHaveCount(0);
  const panel = page.locator("details.card").filter({
    has: page
      .locator("summary")
      .filter({ hasText: "Observaciones completas por fila y columna" }),
  });
  await panel.locator(":scope > summary").click();
  const jump = panel.getByRole("button", {
    name: "Ir a la fila 55",
    exact: true,
  });
  await expect(jump).toBeVisible();
  await page.setViewportSize({ width: 320, height: 844 });
  await jump.click();
  const target = page.getByRole("button", { name: /^Item, fila 55:/ });
  await expect(target).toBeVisible();
  await expect(target).toBeFocused();
  await page.screenshot({
    path: info.outputPath("observacion-movil-celda-enfocada.png"),
  });
  const before = await (
    await page.request.get(`${root}/drafts/${draft.id}/imports/${preview.id}`)
  ).json();
  const download = page.waitForEvent("download");
  const jobResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith("/diagnostics/report-jobs") &&
      response.request().method() === "POST",
  );
  await panel
    .getByRole("button", {
      name: "Descargar informe completo de observaciones",
      exact: true,
    })
    .click();
  expect((await jobResponse).status()).toBe(202);
  const artifact = await download;
  expect(artifact.suggestedFilename()).toMatch(/\.xlsx$/i);
  await artifact.saveAs(info.outputPath("observaciones-qa.xlsx"));
  expect(await artifact.failure()).toBeNull();
  expect(
    await (
      await page.request.get(`${root}/drafts/${draft.id}/imports/${preview.id}`)
    ).json(),
  ).toEqual(before);
  expect(await (await page.request.get(`${root}/versions`)).json()).toEqual(
    versions,
  );
  expect(
    (await (await page.request.get(`${root}/drafts/${draft.id}/rows`)).json())
      .count,
  ).toBe(0);
  // Preserve an authorized local edit through simulated transient read errors.
  // The document popover was intentionally open for the report action. Close
  // it through its summary before interacting with the sheet underneath.
  if ((await documentOptions.getAttribute("open")) !== null) {
    await documentOptions.locator(":scope > summary").click();
  }
  await target.click();
  await expect(target).toBeFocused();
  await page.screenshot({
    path: info.outputPath("observacion-movil-celda-sin-panel.png"),
  });
  await target.press("F2");
  const pending = "QA propuesta local no guardada";
  const editor = page.getByRole("textbox", {
    name: "Valor de Item",
    exact: true,
  });
  await editor.fill(pending);
  await editor.press("Enter");
  if ((await documentOptions.getAttribute("open")) === null) {
    await documentOptions.locator(":scope > summary").click();
  }
  const diagnosticsPattern = `**/imports/${preview.id}/diagnostics?*`;
  for (const [status, code] of [
    [409, "conflict"],
    [503, "service_unavailable"],
  ] as const) {
    await page.route(diagnosticsPattern, (route) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify({ code }),
      }),
    );
    const rejected = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith("/diagnostics") &&
        response.status() === status,
    );
    await panel
      .getByRole("button", { name: "Actualizar observaciones", exact: true })
      .click();
    await rejected;
    await expect(panel.getByRole("alert")).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Hoja de datos", exact: true }),
    ).toBeVisible();
    await expect(target).toContainText(pending);
    await page.unroute(diagnosticsPattern);
    const recovered = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith("/diagnostics") &&
        response.status() === 200,
    );
    await panel
      .getByRole("button", { name: "Actualizar observaciones", exact: true })
      .click();
    await recovered;
  }
  // Real server 404 from a test-only unknown-import URL, not actual revocation.
  const missing = randomUUID();
  await page.route(diagnosticsPattern, (route) =>
    route.continue({
      url: route
        .request()
        .url()
        .replace(
          `/imports/${preview.id}/diagnostics`,
          `/imports/${missing}/diagnostics`,
        ),
    }),
  );
  const notFound = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith("/diagnostics") &&
      response.status() === 404,
  );
  await panel
    .getByRole("button", { name: "Actualizar observaciones", exact: true })
    .click();
  expect((await (await notFound).json()).code).toBe("not_found");
  await expect(
    page.getByRole("region", { name: "Hoja de datos", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText(pending, { exact: true })).toHaveCount(0);
  await page.unroute(diagnosticsPattern);
  expect(
    await (
      await page.request.get(`${root}/drafts/${draft.id}/imports/${preview.id}`)
    ).json(),
  ).toEqual(before);
  await page.reload();
  await expect(
    page.getByRole("region", { name: "Hoja de datos", exact: true }),
  ).toBeVisible();
  if ((await documentOptions.getAttribute("open")) === null) {
    await documentOptions.locator(":scope > summary").click();
  }
  // Separate response simulation for permission_denied; no permission mutation.
  await page.route(diagnosticsPattern, (route) =>
    route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ code: "permission_denied" }),
    }),
  );
  await panel.locator(":scope > summary").click();
  await expect(
    page.getByRole("region", { name: "Hoja de datos", exact: true }),
  ).toHaveCount(0);
  await page.unroute(diagnosticsPattern);
  await info.attach("diagnostics-fault-modes", {
    body: JSON.stringify({
      transientResponsesSimulated: [409, 503],
      permissionDeniedResponseSimulated: true,
      missingImportRequestRewriteReal404: true,
      actualGrantsChanged: false,
    }),
    contentType: "application/json",
  });
});
