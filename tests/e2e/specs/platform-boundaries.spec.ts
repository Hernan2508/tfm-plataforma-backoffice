import { assertBrowserFixtureLocation } from "../isolated-browser-context";
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fillSecret } from "../sensitive";

// Hard fail before reading credentials or logging in to any previous environment.
test("Plataforma efimera limites HTTP y pipeline export real", async ({
  page,
  browser,
}, info) => {
  test.setTimeout(150_000);
  const fixturePath = process.env.INC001_FIXTURES || "";
  assertBrowserFixtureLocation(fixturePath);
  expect(process.env.INC001_MAILPIT_URL || "").toBe("");
  const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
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
  const request = page.context().request;
  const cookies = await page.context().cookies();
  const csrf = cookies.find((cookie) => cookie.name === "tfm_csrftoken")?.value;
  expect(csrf).toBeTruthy();
  const headers = { "X-CSRFToken": csrf! };
  const preferences = await request.get("/api/v1/notifications/preferences");
  expect(preferences.status()).toBe(200);
  const original = await preferences.json();
  const body = {
    expected_revision: original.revision,
    preferences: original.preferences,
  };
  // APIRequestContext does not invent a CSRF header for this negative.
  expect(
    (
      await request.patch("/api/v1/notifications/preferences", { data: body })
    ).status(),
  ).toBe(403);
  for (const suffix of [
    "notifications?page=1&page=2",
    "notifications/groups?read_status=all&read_status=unread",
    "notifications/changes?cursor=x&cursor=y",
    `notifications/changes?cursor=${"x".repeat(1025)}`,
    "notifications/events?cursor=x&cursor=y",
  ]) {
    expect((await request.get(`/api/v1/${suffix}`)).status()).toBe(400);
  }
  for (const path of ["notifications", "notifications/groups"]) {
    const response = await request.get(
      `/api/v1/${path}?page=${"9".repeat(400)}`,
    );
    if (response.status() !== 200) {
      const error = await response.json();
      const code = /^[a-z_]{1,64}$/.test(error.code)
        ? error.code
        : "unclassified";
      console.log(
        JSON.stringify({
          check: "page-overflow",
          path,
          status: response.status(),
          code,
        }),
      );
    }
    expect
      .soft([200, 400], `page overflow on ${path}`)
      .toContain(response.status());
    if (response.status() === 200)
      expect((await response.json()).results).toHaveLength(0);
  }
  for (const data of [
    `{"expected_revision":${original.revision},"expected_revision":${original.revision},"preferences":${JSON.stringify(original.preferences)}}`,
    `{"expected_revision":${"[".repeat(512)}0${"]".repeat(512)},"preferences":${JSON.stringify(original.preferences)}}`,
  ]) {
    expect(
      (
        await request.patch("/api/v1/notifications/preferences", {
          data,
          headers: { ...headers, "Content-Type": "application/json" },
        })
      ).status(),
    ).toBe(400);
  }
  expect(
    (await (await request.get("/api/v1/notifications/preferences")).json())
      .revision,
  ).toBe(original.revision);
  // /ready belongs to the backend root, outside the frontend /api proxy.
  // Integration checks it internally; no backend host port is exposed here.

  const master = fixture.operational_masters.matriz_unica;
  const masterPath = `/api/v1/masters/${master.id}`;
  const versionsBefore = await (
    await request.get(`${masterPath}/versions`)
  ).json();
  const masterBefore = await (await request.get(masterPath)).json();
  const draftResponse = await request.post(`${masterPath}/drafts`, {
    data: { expected_revision: masterBefore.revision, period: "2026-10" },
    headers,
  });
  expect(draftResponse.status()).toBe(201);
  const draft = await draftResponse.json();
  const finishJob = async (data: object) => {
    const created = await request.post(`${masterPath}/jobs`, { data, headers });
    expect(created.status()).toBe(202);
    let { job } = await created.json();
    await expect
      .poll(
        async () => {
          const response = await request.get(`/api/v1/jobs/${job.id}`);
          expect(response.status()).toBe(200);
          ({ job } = await response.json());
          return job.status;
        },
        { timeout: 25_000, intervals: [500, 1000, 2000] },
      )
      .toBe("succeeded");
    return job;
  };
  const imported = await finishJob({
    request_id: randomUUID(),
    kind: "import",
    draft_id: draft.id,
    expected_revision: draft.revision,
    source_id: master.source_id,
  });
  expect(Object.keys(imported.result).sort()).toEqual([
    "draft_id",
    "import_id",
  ]);
  const previewPath = `${masterPath}/drafts/${draft.id}/imports/${imported.result.import_id}`;
  const preview = await (await request.get(previewPath)).json();
  const checked = await finishJob({
    request_id: randomUUID(),
    kind: "validate",
    draft_id: draft.id,
    import_id: preview.id,
    expected_revision: preview.revision,
    expected_draft_revision: preview.draft_revision,
  });
  expect(checked.result).toEqual(imported.result);
  const staged = await (await request.get(previewPath)).json();
  expect(staged.status).toBe("preview");
  const draftAfter = await (
    await request.get(`${masterPath}/drafts/${draft.id}`)
  ).json();
  expect(draftAfter.status).toBe("draft");
  const draftRows = await (
    await request.get(`${masterPath}/drafts/${draft.id}/rows`)
  ).json();
  expect(draftRows.count).toBe(0);
  expect(await (await request.get(`${masterPath}/versions`)).json()).toEqual(
    versionsBefore,
  );
  const terminal = [];
  // Sequential: at most one new pending job, below the actor/global reservations.
  for (const format of ["csv", "xlsx"]) {
    const jobBody = {
      request_id: randomUUID(),
      kind: "export",
      format,
      context: { kind: "source", source_id: master.source_id },
    };
    const endpoint = `/api/v1/masters/${master.id}/jobs`;
    expect((await request.post(endpoint, { data: jobBody })).status()).toBe(
      403,
    );
    const created = await request.post(endpoint, { data: jobBody, headers });
    expect(created.status()).toBe(202);
    let { job } = await created.json();
    const replay = await request.post(endpoint, { data: jobBody, headers });
    expect(replay.status()).toBe(202);
    expect((await replay.json()).job.id).toBe(job.id);
    let completed = 0;
    await expect
      .poll(
        async () => {
          const response = await request.get(`/api/v1/jobs/${job.id}`);
          expect(response.status()).toBe(200);
          ({ job } = await response.json());
          expect(job.progress.completed).toBeGreaterThanOrEqual(completed);
          completed = job.progress.completed;
          return job.status;
        },
        { timeout: 25_000, intervals: [500, 1000, 2000] },
      )
      .toBe("succeeded");
    expect(Object.keys(job.result).sort()).toEqual([
      "download_url",
      "expires_at",
    ]);
    const url = new URL(job.result.download_url, process.env.INC001_BASE_URL);
    expect(url.origin).toBe(process.env.INC001_BASE_URL);
    const download = await request.get(url.toString());
    expect(download.status()).toBe(200);
    expect(download.headers()["cache-control"]).toContain("no-store");
    expect(download.headers()["x-content-type-options"]).toBe("nosniff");
    expect(download.headers()["content-disposition"]).toMatch(/^attachment;/);
    expect((await download.body()).length).toBeGreaterThan(0);
    terminal.push({ id: job.id, format, status: job.status, completed });
  }
  const foreignContext = await browser.newContext({
    baseURL: process.env.INC001_BASE_URL,
  });
  try {
    const foreignPage = await foreignContext.newPage();
    await loginSynthetic(foreignPage, fixture.profiles.outsider);
    const foreignCsrf = (await foreignContext.cookies()).find(
      (cookie) => cookie.name === "tfm_csrftoken",
    )!.value;
    for (const completedJob of terminal) {
      expect(
        (
          await foreignContext.request.get(`/api/v1/jobs/${completedJob.id}`)
        ).status(),
      ).toBe(404);
      expect(
        (
          await foreignContext.request.get(
            `/api/v1/jobs/${completedJob.id}/download`,
          )
        ).status(),
      ).toBe(404);
      expect(
        (
          await foreignContext.request.post(
            `/api/v1/jobs/${completedJob.id}/cancel`,
            {
              data: {},
              headers: { "X-CSRFToken": foreignCsrf },
            },
          )
        ).status(),
      ).toBe(404);
    }
  } finally {
    await foreignContext.close();
  }
  const bell = page.getByRole("button", {
    name: "Notificaciones",
    exact: true,
  });
  await bell.click();
  const inbox = page.getByRole("dialog", {
    name: "Notificaciones",
    exact: true,
  });
  await expect(inbox).toBeVisible();
  await inbox
    .getByRole("button", { name: "Cerrar notificaciones", exact: true })
    .click();
  await expect(bell).toBeFocused();
  await page.screenshot({
    path: info.outputPath("plataforma-efimera-inicio.png"),
  });
  await info.attach("jobs-resumen", {
    body: JSON.stringify(terminal),
    contentType: "application/json",
  });
});

function isolatedFixture() {
  const file = process.env.INC001_FIXTURES || "";
  assertBrowserFixtureLocation(file);
  expect(process.env.INC001_MAILPIT_URL || "").toBe("");
  return JSON.parse(readFileSync(file, "utf8"));
}

async function loginSynthetic(
  page: import("@playwright/test").Page,
  profile: { email: string; password: string },
) {
  await page.goto("/login");
  await page.getByLabel("Correo", { exact: true }).fill(profile.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    profile.password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
}

test("Plataforma efimera SSE real fallback changes y revocacion", async ({
  page,
  playwright,
}, info) => {
  test.setTimeout(150_000);
  const fixture = isolatedFixture();
  let pageInboxReads = 0;
  let pageChanges = 0;
  let openedStreams = 0;
  const wireStatuses: { path: string; status: number }[] = [];
  const activeStreams = new Set<import("@playwright/test").Request>();
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/v1/notifications") pageInboxReads++;
    if (path === "/api/v1/notifications/changes") pageChanges++;
  });
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (
      path === "/api/v1/notifications/changes" ||
      path === "/api/v1/notifications/events"
    ) {
      wireStatuses.push({ path, status: response.status() });
    }
    if (
      new URL(response.url()).pathname === "/api/v1/notifications/events" &&
      response.status() === 200
    ) {
      openedStreams++;
      activeStreams.add(response.request());
    }
  });
  page.on("requestfinished", (request) => activeStreams.delete(request));
  page.on("requestfailed", (request) => activeStreams.delete(request));
  await loginSynthetic(page, fixture.profiles.empty);
  try {
    await expect
      .poll(() => openedStreams, { timeout: 15_000 })
      .toBeGreaterThan(0);
  } catch (error) {
    console.log(
      JSON.stringify({
        check: "realtime-admission",
        pageChanges,
        wireStatuses,
      }),
    );
    throw error;
  }
  const external = await playwright.request.newContext({
    baseURL: process.env.INC001_BASE_URL,
    storageState: await page.context().storageState(),
  });
  const csrf = (await page.context().cookies()).find(
    (cookie) => cookie.name === "tfm_csrftoken",
  )!.value;
  const headers = { "X-CSRFToken": csrf };
  const noticeCount = async () => {
    const response = await external.get(
      "/api/v1/notifications?read_status=unread",
    );
    expect(response.status()).toBe(200);
    return (await response.json()).unread_count as number;
  };
  const mutate = async (phase: string) => {
    const response = await external.patch("/api/v1/profile", {
      data: { job_title: `QA ${phase} ${randomUUID()}` },
      headers,
    });
    expect(response.status()).toBe(200);
  };
  try {
    const before = await noticeCount();
    const readsBefore = pageInboxReads;
    const changesBefore = pageChanges;
    // No page navigation, focus/visibility dispatch, UI event injection or inbox mock.
    await mutate("SSE");
    await expect
      .poll(() => pageInboxReads, { timeout: 15_000 })
      .toBeGreaterThan(readsBefore);
    expect(pageChanges).toBe(changesBefore);
    await expect.poll(noticeCount, { timeout: 10_000 }).toBeGreaterThan(before);
    const bell = page.getByRole("button", {
      name: "Notificaciones",
      exact: true,
    });
    await expect(bell.locator(".notifications-count")).toHaveText(
      String(before + 1),
    );

    let blocked = 0;
    let fallbackBefore = 0;
    let readsAtFallback = 0;
    await page.route("**/api/v1/notifications/events*", async (route) => {
      blocked++;
      if (blocked === 1) {
        fallbackBefore = pageChanges;
        readsAtFallback = pageInboxReads;
        const count = await noticeCount();
        const snapshot = await external.get("/api/v1/notifications/changes");
        expect(snapshot.status()).toBe(200);
        const { cursor } = await snapshot.json();
        await mutate("fallback");
        await expect
          .poll(noticeCount, { timeout: 10_000 })
          .toBeGreaterThan(count);
        // The notice row commits before asynchronous outbox distribution advances
        // the durable inbox clock. Wait for that signal, without refreshing the UI.
        await expect
          .poll(
            async () => {
              const response = await external.get(
                `/api/v1/notifications/changes?${new URLSearchParams({ cursor })}`,
              );
              expect(response.status()).toBe(200);
              return (await response.json()).changed;
            },
            { timeout: 10_000, intervals: [250, 500, 1000] },
          )
          .toBe(true);
      }
      await route.abort("connectionfailed");
    });
    // Existing stream finishes naturally at its server bound; next stream alone fails.
    await expect.poll(() => blocked, { timeout: 30_000 }).toBeGreaterThan(0);
    await expect
      .poll(() => pageChanges, { timeout: 15_000 })
      .toBeGreaterThan(fallbackBefore);
    await expect
      .poll(() => pageInboxReads, { timeout: 15_000 })
      .toBeGreaterThan(readsAtFallback);
    await expect(bell.locator(".notifications-count")).toHaveText(
      String(before + 2),
    );
    const streamsBeforeRecovery = openedStreams;
    await page.unroute("**/api/v1/notifications/events*");
    await expect
      .poll(() => openedStreams, { timeout: 45_000 })
      .toBeGreaterThan(streamsBeforeRecovery);
    expect(blocked).toBeLessThanOrEqual(2);

    await bell.click();
    await expect(
      page.getByRole("dialog", { name: "Notificaciones", exact: true }),
    ).toBeVisible();
    const revoked = await external.post("/api/v1/auth/sessions/revoke-all", {
      data: {},
      headers,
    });
    expect(revoked.status()).toBe(204);
    await expect(bell.locator(".notifications-count")).toHaveCount(0, {
      timeout: 25_000,
    });
    await expect(page.locator(".notifications-history li")).toHaveCount(0);
    await expect.poll(() => activeStreams.size, { timeout: 10_000 }).toBe(0);
    expect((await external.get("/api/v1/notifications/changes")).status()).toBe(
      403,
    );
    await info.attach("realtime-resumen", {
      body: JSON.stringify({
        pageInboxReads,
        pageChanges,
        openedStreams,
        blocked,
        revoked: true,
      }),
      contentType: "application/json",
    });
  } finally {
    await external.dispose();
  }
});

test("Plataforma efimera veinte lecturas concurrencia dos", async ({
  page,
}, info) => {
  test.setTimeout(45_000);
  const fixture = isolatedFixture();
  await loginSynthetic(page, fixture.profiles.reader);
  const samples: { index: number; status: number; milliseconds: number }[] = [];
  let active = 0;
  let peak = 0;
  for (let index = 0; index < 20; index += 2) {
    await Promise.all(
      [index, index + 1].map(async (current) => {
        active++;
        peak = Math.max(peak, active);
        const started = performance.now();
        try {
          const response = await page
            .context()
            .request.get(
              current % 2 === 0
                ? "/api/v1/notifications?read_status=all"
                : "/api/v1/notifications/groups?read_status=all",
            );
          samples.push({
            index: current,
            status: response.status(),
            milliseconds: Math.round(performance.now() - started),
          });
          expect(response.status()).toBe(200);
        } finally {
          active--;
        }
      }),
    );
  }
  expect(samples).toHaveLength(20);
  expect(peak).toBe(2);
  await info.attach("lecturas-acotadas", {
    body: JSON.stringify({
      requests: 20,
      concurrency: peak,
      samples: samples.sort((a, b) => a.index - b.index),
      slaCertified: false,
    }),
    contentType: "application/json",
  });
});
