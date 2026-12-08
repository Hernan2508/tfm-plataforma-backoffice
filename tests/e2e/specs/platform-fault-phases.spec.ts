import { test, expect, type APIRequestContext } from "@playwright/test";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";

const qaRoot = "E:/Maestria/TFM/.local-runtime/qa/63356fc05c24";
const checkpoint = `${qaRoot}/faults/worker-export-checkpoint.json`;
function fixtureForPhase(phase: string) {
  expect(process.env.INC001_BASE_URL).toBe("http://127.0.0.1:15176");
  expect(process.env.INC001_QA_FAULT_PHASE).toBe(phase);
  const file = process.env.INC001_FIXTURES || "";
  expect(file.replaceAll("\\", "/")).toMatch(
    /^E:\/Maestria\/TFM\/\.local-runtime\/qa\/63356fc05c24\/fixtures\//i,
  );
  expect(process.env.INC001_MAILPIT_URL || "").toBe("");
  return JSON.parse(readFileSync(file, "utf8"));
}
async function csrfHeaders(request: APIRequestContext) {
  expect((await request.get("/api/v1/auth/csrf")).status()).toBe(200);
  const csrf = (await request.storageState()).cookies.find(
    (cookie) => cookie.name === "tfm_csrftoken",
  )?.value;
  expect(csrf).toBeTruthy();
  return { "X-CSRFToken": csrf! };
}
async function login(
  request: APIRequestContext,
  profile: { email: string; password: string },
  expectedStatus = 200,
) {
  const headers = await csrfHeaders(request);
  const response = await request.post("/api/v1/auth/login", {
    data: { email: profile.email, password: profile.password },
    headers,
  });
  // Never attach payload, credential, cookie or response body to reports.
  expect(response.status()).toBe(expectedStatus);
  return response;
}

test("Plataforma fallo Redis detenido login cerrado", async ({
  playwright,
}, info) => {
  const fixture = fixtureForPhase("redis-down");
  const request = await playwright.request.newContext({
    baseURL: process.env.INC001_BASE_URL,
  });
  try {
    const response = await login(request, fixture.profiles.editor, 503);
    expect((await response.json()).code).toBe("service_unavailable");
    await info.attach("redis-down", {
      body: JSON.stringify({
        loginStatus: 503,
        code: "service_unavailable",
        resets: 0,
      }),
      contentType: "application/json",
    });
  } finally {
    await request.dispose();
  }
});

test("Plataforma fallo Redis recuperado login y lectura", async ({
  playwright,
}, info) => {
  const fixture = fixtureForPhase("redis-recovered");
  const request = await playwright.request.newContext({
    baseURL: process.env.INC001_BASE_URL,
  });
  try {
    await login(request, fixture.profiles.editor);
    expect((await request.get("/api/v1/auth/me")).status()).toBe(200);
    expect((await request.get("/api/v1/notifications")).status()).toBe(200);
    await info.attach("redis-recovered", {
      body: JSON.stringify({ loginStatus: 200, readStatus: 200, resets: 0 }),
      contentType: "application/json",
    });
  } finally {
    await request.dispose();
  }
});

test("Plataforma fallo worker pausado un export queued", async ({
  playwright,
}, info) => {
  const fixture = fixtureForPhase("worker-paused");
  // A separate existing synthetic actor avoids touching the realtime actor's epoch.
  // It remains the same actor for queue/recovery; no quota is reset or bypassed.
  expect(existsSync(checkpoint)).toBe(false);
  const request = await playwright.request.newContext({
    baseURL: process.env.INC001_BASE_URL,
  });
  try {
    await login(request, fixture.profiles.admin_visual);
    const headers = await csrfHeaders(request);
    const master = fixture.operational_masters.matriz_unica;
    const requestId = randomUUID();
    const body = {
      request_id: requestId,
      kind: "export",
      format: "xlsx",
      context: { kind: "source", source_id: master.source_id },
    };
    const created = await request.post(`/api/v1/masters/${master.id}/jobs`, {
      data: body,
      headers,
    });
    expect(created.status()).toBe(202);
    const { job } = await created.json();
    expect(job.status).toBe("queued");
    expect(job.result).toBeNull();
    mkdirSync(`${qaRoot}/faults`, { recursive: true });
    // Exclusive creation preserves an earlier receipt; no cookie/key/session stored.
    writeFileSync(
      checkpoint,
      JSON.stringify({
        job_id: job.id,
        request_id: requestId,
        expectations: {
          actor_id: fixture.profiles.admin_visual.id,
          master_id: master.id,
          source_id: master.source_id,
          format: "xlsx",
          terminal: "succeeded",
          replay_same_job: true,
        },
      }),
      { flag: "wx" },
    );
    for (let index = 0; index < 3; index++) {
      const response = await request.get(`/api/v1/jobs/${job.id}`);
      expect(response.status()).toBe(200);
      const current = (await response.json()).job;
      expect(current.status).toBe("queued");
      expect(current.result).toBeNull();
    }
    await info.attach("worker-paused", {
      body: JSON.stringify({
        job_id: job.id,
        reads: 3,
        status: "queued",
        result: null,
      }),
      contentType: "application/json",
    });
  } finally {
    await request.dispose();
  }
});

test("Plataforma fallo worker reanudado terminal y replay unico", async ({
  playwright,
}, info) => {
  test.setTimeout(40_000);
  const fixture = fixtureForPhase("worker-recovered");
  const state = JSON.parse(readFileSync(checkpoint, "utf8"));
  expect(state.expectations.actor_id).toBe(fixture.profiles.admin_visual.id);
  expect(state.expectations.master_id).toBe(
    fixture.operational_masters.matriz_unica.id,
  );
  const request = await playwright.request.newContext({
    baseURL: process.env.INC001_BASE_URL,
  });
  try {
    await login(request, fixture.profiles.admin_visual);
    const headers = await csrfHeaders(request);
    let job: any;
    await expect
      .poll(
        async () => {
          const response = await request.get(`/api/v1/jobs/${state.job_id}`);
          expect(response.status()).toBe(200);
          ({ job } = await response.json());
          return job.status;
        },
        { timeout: 25_000, intervals: [500, 1000, 2000] },
      )
      .toBe("succeeded");
    const replay = await request.post(
      `/api/v1/masters/${state.expectations.master_id}/jobs`,
      {
        headers,
        data: {
          request_id: state.request_id,
          kind: "export",
          format: state.expectations.format,
          context: { kind: "source", source_id: state.expectations.source_id },
        },
      },
    );
    expect(replay.status()).toBe(202);
    const replayJob = (await replay.json()).job;
    expect(replayJob.id).toBe(state.job_id);
    expect(replayJob.status).toBe("succeeded");
    expect(replayJob.result).toEqual(job.result);
    const url = new URL(job.result.download_url, process.env.INC001_BASE_URL);
    expect(url.origin).toBe(process.env.INC001_BASE_URL);
    const download = await request.get(url.toString());
    expect(download.status()).toBe(200);
    expect(download.headers()["cache-control"]).toContain("no-store");
    expect((await download.body()).length).toBeGreaterThan(0);
    await info.attach("worker-recovered", {
      body: JSON.stringify({
        job_id: job.id,
        status: job.status,
        replay_same_job: true,
        downloadStatus: 200,
      }),
      contentType: "application/json",
    });
  } finally {
    await request.dispose();
  }
});
