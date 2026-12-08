import {
  test,
  expect,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  assertBrowserContract,
  assertBrowserFixtureLocation,
  browserQA,
} from "../isolated-browser-context";
import { accessRequestMessages } from "../access-request-mailpit";
import { fillSecret, openLink } from "../sensitive";
import type { components } from "../../../frontend/src/contract";

// Prepared only. Root authorizes the exact candidate/window before execution.
// B02+B03: one normal admin login, one normal activated-applicant login,
// three public attempts in this process, no fallback/retries. Root approved
// these three after the prior failed run's two, total origin ceiling five.
// All session material stays RAM; the previous request/account are preserved.
const cohort = randomUUID();
let publicAttempts = 0;
let loginAttempted = false;
let administrativeSession:
  | { actorId: string; cookies: Awaited<ReturnType<BrowserContext["cookies"]>> }
  | undefined;

function fixture() {
  expect(process.env.INC001_QA_ACCESS_REQUEST).toBe("contract119-approved");
  const context = browserQA();
  if (!context)
    expect(process.env.INC001_BASE_URL).toBe("http://127.0.0.1:15176");
  expect(process.env.INC001_MAILPIT_URL || "").toBe("");
  expect(test.info().project.name).toBe("desktop");
  expect(test.info().config.workers).toBe(1);
  expect(test.info().project.retries).toBe(0);
  expect(test.info().config.maxFailures).toBe(1);
  expect(test.info().project.use.trace).toBe("off");
  expect(test.info().project.use.video).toBe("off");
  expect(test.info().project.use.screenshot).toBe("off");
  expect(test.info().project.use.storageState).toBeUndefined();
  if (!context)
    expect(process.env.INC001_QA_BACKEND_IMAGE).toBe(
      "sha256:5eb49e718fbf21ab4eda111a9f493701c47b4893a0a5e24fce081e6b682a6df9",
    );
  assertBrowserContract(
    "570af772ac9e7507b881de8dcedb8b964a336eaac86a540ffa3364fad13cd1fd",
  );
  const file = process.env.INC001_FIXTURES || "";
  assertBrowserFixtureLocation(file);
  const data = JSON.parse(readFileSync(file, "utf8"));
  const key = process.env.INC001_ACCESS_REQUEST_ADMIN_PROFILE || "";
  expect(key).toMatch(/^(profiles|team_profiles)\.[a-z_]+$/);
  const [group, name] = key.split(".");
  const admin = data[group]?.[name];
  expect(
    Boolean(admin?.id && admin?.password && admin?.email?.endsWith(".test")),
  ).toBe(true);
  return admin as { id: string; email: string; password: string };
}

async function verifyAdmin(page: Page, actorId: string) {
  const response = await page.request.get("/api/v1/auth/me");
  expect(
    response.status(),
    "Invalid session: no fallback login authorized",
  ).toBe(200);
  expect((await response.json()).user.id).toBe(actorId);
  const capability = await page.request.get(
    "/api/v1/users/access-request-options",
  );
  expect(capability.status()).toBe(200);
  expect(await capability.json()).toEqual({ can_review_access_requests: true });
  const preferences = await page.request.get(
    "/api/v1/notifications/preferences",
  );
  expect(preferences.status()).toBe(200);
  expect(
    (await preferences.json()).preferences.invitations,
    "Prepared synthetic admin must accept invitation/access-request notices",
  ).toBe(true);
}

async function adminContext(browser: Browser, reuse: boolean) {
  const admin = fixture();
  const context = await browser.newContext({
    baseURL: process.env.INC001_BASE_URL,
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  try {
    if (reuse) {
      expect(
        administrativeSession,
        "No memory session; do not login again",
      ).toBeDefined();
      expect(administrativeSession!.actorId).toBe(admin.id);
      await context.addCookies(administrativeSession!.cookies);
    } else {
      expect(loginAttempted).toBe(false);
      loginAttempted = true;
      await page.goto("/login");
      await page.getByLabel("Correo", { exact: true }).fill(admin.email);
      await fillSecret(
        page.getByLabel("Contraseña", { exact: true }),
        admin.password,
      );
      await page.getByRole("button", { name: "Entrar", exact: true }).click();
      await expect(
        page.getByRole("heading", { name: "Inicio", exact: true }),
      ).toBeVisible();
    }
    await verifyAdmin(page, admin.id);
    const options = await page.request.get("/api/v1/users/invitation-options");
    expect(options.status()).toBe(200);
    const body: components["schemas"]["UserInvitationOptions"] =
      await options.json();
    expect(body.areas.map((area) => area.area.code)).toEqual(
      expect.arrayContaining(["COM", "STC"]),
    );
    administrativeSession = {
      actorId: admin.id,
      cookies: await context.cookies(process.env.INC001_BASE_URL!),
    };
    return { context, page, options: body };
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function observePublicBudget(page: Page) {
  await page.route("**/api/v1/auth/access-requests**", async (route) => {
    const request = route.request();
    if (
      request.method() === "POST" &&
      [
        "/api/v1/auth/access-requests",
        "/api/v1/auth/access-requests/resend",
      ].includes(new URL(request.url()).pathname)
    ) {
      publicAttempts++;
      if (publicAttempts > 3) {
        await route.abort("blockedbyclient");
        throw new Error("Approved three-attempt public QA budget exceeded");
      }
    }
    await route.continue();
  });
}

async function submitAndVerify(page: Page, email: string, resend: boolean) {
  await observePublicBudget(page);
  await page.goto("/create-access");
  await page.getByLabel("Nombres", { exact: true }).fill("Solicitante QA");
  await page
    .getByLabel("Apellidos", { exact: true })
    .fill(resend ? "Aprobación" : "Rechazo");
  await page.getByLabel("Correo electrónico", { exact: true }).fill(email);
  for (const code of ["COM", "STC"])
    await page
      .getByRole("checkbox", { name: new RegExp(`^${code}\\b`) })
      .check();
  await page
    .getByLabel("¿Para qué necesitas acceso?", { exact: true })
    .fill("Motivo sintético privado QA");
  const receipt = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/v1/auth/access-requests",
  );
  await page
    .getByRole("button", { name: "Solicitar acceso", exact: true })
    .click();
  const accepted = await receipt;
  expect(accepted.status()).toBe(202);
  expect(await accepted.json()).toEqual({ status: "accepted" });
  await expect(page.getByRole("status")).toContainText("Solicitud recibida");
  if (resend) {
    await page
      .getByText("¿No encuentras el correo de confirmación?", { exact: true })
      .click();
    const repeated = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          "/api/v1/auth/access-requests/resend",
    );
    await page
      .getByRole("button", { name: "Reenviar confirmación", exact: true })
      .click();
    expect((await repeated).status()).toBe(202);
  }
  let link = "";
  await expect
    .poll(
      () => {
        const messages = accessRequestMessages(email);
        const links = messages.flatMap(
          (message) =>
            message.text.match(
              /https?:\/\/[^\s<>"']+\/access-requests\/confirm#token=[^\s<>"']+/g,
            ) || [],
        );
        if (links.length === 1) link = links[0];
        return links.length;
      },
      { timeout: 25_000, intervals: [500, 1000] },
    )
    .toBe(1);
  expect(
    (await page.context().cookies()).some(
      (cookie) => cookie.name === "tfm_sessionid",
    ),
  ).toBe(false);
  let confirmations = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/v1/auth/access-requests/confirm"
    )
      confirmations++;
  });
  await openLink(page, link);
  await expect(
    page.getByRole("button", { name: "Confirmar correo", exact: true }),
  ).toBeEnabled();
  expect(new URL(page.url()).hash).toBe("");
  expect(confirmations).toBe(0);
  const confirmed = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        "/api/v1/auth/access-requests/confirm",
  );
  await page
    .getByRole("button", { name: "Confirmar correo", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  expect((await confirmed).status()).toBe(204);
  await expect(
    page.getByRole("heading", { name: "Correo confirmado", exact: true }),
  ).toBeVisible();
  expect(confirmations).toBe(1);
  expect(
    (await page.context().cookies()).some(
      (cookie) => cookie.name === "tfm_sessionid",
    ),
  ).toBe(false);
}

async function review(page: Page, email: string) {
  await page.goto("/users?tab=access-requests");
  const tab = page.getByRole("tab", { name: /^Solicitudes/ });
  await expect(tab).toHaveAttribute("aria-selected", "true");
  const row = page
    .locator(".access-requests-table tbody tr")
    .filter({ hasText: email });
  await expect(row).toHaveCount(1);
  await expect(row).not.toContainText("Motivo sintético privado QA");
  await row.getByRole("button", { name: /^Revisar solicitud de / }).click();
  const dialog = page.getByRole("dialog", {
    name: "Revisar solicitud de acceso",
    exact: true,
  });
  await expect(dialog).toContainText("Motivo sintético privado QA");
  return dialog;
}

test.describe.serial("Solicitud acceso ciclo real", () => {
  test("AR-B02 aprobar invitar activar con correo Mailpit y sesion admin normal", async ({
    page,
    browser,
  }) => {
    test.setTimeout(150_000);
    fixture();
    const email = `qa-access-request-approve-${cohort}@acceptance.test`;
    const admin = await adminContext(browser, false);
    try {
      // Verify actor/authority/preferences before spending public attempts.
      await submitAndVerify(page, email, true);
      await expect
        .poll(
          async () => {
            const response = await admin.page.request.get(
              "/api/v1/notifications",
            );
            expect(response.status()).toBe(200);
            const notices = (await response.json()).results;
            return notices.some(
              (notice: components["schemas"]["Notification"]) =>
                notice.kind === "access_request.received" &&
                notice.target_url === "/users?tab=access-requests",
            );
          },
          { timeout: 25_000 },
        )
        .toBe(true);
      const dialog = await review(admin.page, email);
      for (const code of ["COM", "STC"]) {
        await dialog
          .locator(".invitation-areas")
          .getByRole("checkbox", { name: new RegExp(`^${code}\\b`) })
          .check();
        await dialog
          .getByLabel(`Rol en ${code}`, { exact: true })
          .selectOption(code === "COM" ? "administrator" : "viewer");
      }
      // Administrator proposes a base, which is not the intended final set.
      // Remove every proposed permission/delegation through the actual UI,
      // then choose exactly one nondelegable compatible scope permission.
      const comAccess = dialog.getByRole("region", {
        name: "Acceso en COM",
        exact: true,
      });
      // Permission sections and master subsections now start collapsed.
      // Open them through their real controls before editing any checkbox.
      for (const section of await comAccess.locator("details").all()) {
        if (
          !(await section.evaluate(
            (element) => (element as HTMLDetailsElement).open,
          ))
        ) {
          await section.locator(":scope > summary").click();
        }
      }
      for (let index = 0; index < 100; index++) {
        const selected = comAccess.locator('input[type="checkbox"]:checked');
        if (!(await selected.count())) break;
        await selected.first().uncheck();
      }
      await expect(
        comAccess.locator('input[type="checkbox"]:checked'),
      ).toHaveCount(0);
      await comAccess
        .getByRole("checkbox", { name: "Consultar usuarios", exact: true })
        .check();
      await dialog
        .getByRole("checkbox", {
          name: "He revisado las áreas, los roles y los permisos propuestos.",
          exact: true,
        })
        .check();
      const approval = admin.page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          /\/users\/access-requests\/[^/]+\/approve$/.test(
            new URL(response.url()).pathname,
          ),
      );
      await dialog
        .getByRole("button", { name: "Aprobar e invitar", exact: true })
        .click();
      const approved = await approval;
      expect(approved.status()).toBe(200);
      const submitted: components["schemas"]["ApproveAccessRequest"] = approved
        .request()
        .postDataJSON();
      expect(submitted.area_assignments).toHaveLength(2);
      const comOption = admin.options.areas.find(
        (area) => area.area.code === "COM",
      )!;
      const stcOption = admin.options.areas.find(
        (area) => area.area.code === "STC",
      )!;
      expect(
        submitted.area_assignments.find(
          (area) => area.area_id === comOption.area.id,
        )?.role,
      ).toBe("administrator");
      expect(
        submitted.area_assignments.find(
          (area) => area.area_id === stcOption.area.id,
        )?.role,
      ).toBe("viewer");
      const permissions = submitted.area_assignments.flatMap(
        (area) => area.permissions,
      );
      expect(permissions).toHaveLength(1);
      expect(permissions[0]).toMatchObject({
        capability: "accounts.read",
        resource_id: null,
        delegable: false,
      });
      const result: components["schemas"]["AccessRequestDecisionResult"] =
        await approved.json();
      expect(result.status).toBe("approved");
      expect(result.approved_area_ids).toHaveLength(2);
      await expect(dialog).toContainText("Activación pendiente de aceptación");
      await dialog.screenshot({
        path: test
          .info()
          .outputPath("solicitud-aprobada-activacion-pendiente.png"),
      });
      let invitation = "";
      await expect
        .poll(
          () => {
            const messages = accessRequestMessages(email);
            const approvedMessages = messages.filter(
              (message) =>
                message.text.includes("solicitud de acceso fue aprobada") &&
                message.text.includes("/invitations/accept#token="),
            );
            const links = approvedMessages.flatMap(
              (message) =>
                message.text.match(
                  /https?:\/\/[^\s<>"']+\/invitations\/accept#token=[^\s<>"']+/g,
                ) || [],
            );
            if (links.length === 1) invitation = links[0];
            return {
              messages: messages.length,
              approved: approvedMessages.length,
              links: links.length,
            };
          },
          { timeout: 25_000, intervals: [500, 1000] },
        )
        .toEqual({ messages: 2, approved: 1, links: 1 });
      await openLink(page, invitation);
      const password = "Qa9!" + randomBytes(30).toString("base64url");
      await fillSecret(
        page.getByLabel("Nueva contraseña", { exact: true }),
        password,
      );
      await fillSecret(
        page.getByLabel("Confirmar nueva contraseña", { exact: true }),
        password,
      );
      const activation = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname ===
            "/api/v1/auth/invitations/accept",
      );
      await page
        .getByRole("button", { name: "Activar cuenta", exact: true })
        .click();
      expect((await activation).status()).toBe(204);
      await expect(
        page.getByRole("button", { name: "Entrar", exact: true }),
      ).toBeVisible();
      expect(
        (await page.context().cookies()).some(
          (cookie) => cookie.name === "tfm_sessionid",
        ),
      ).toBe(false);
      await dialog
        .getByRole("button", { name: "Actualizar revisión", exact: true })
        .click();
      await expect(dialog).toContainText(
        "Activación acreditada por aceptación de la invitación",
      );
      const detail = await admin.page.request.get(
        `/api/v1/users/access-requests/${result.id}`,
      );
      expect(detail.status()).toBe(200);
      expect((await detail.json()).account.status).toBe("active");
      // Activation itself was sessionless. Now use one explicit normal login
      // to prove actual backend identity, both roles and only the chosen grant.
      await page.getByLabel("Correo", { exact: true }).fill(email);
      await fillSecret(
        page.getByLabel("Contraseña", { exact: true }),
        password,
      );
      const login = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === "/api/v1/auth/login",
      );
      await page.getByRole("button", { name: "Entrar", exact: true }).click();
      expect((await login).status()).toBe(200);
      await expect(
        page.getByRole("heading", { name: "Inicio", exact: true }),
      ).toBeVisible();
      const meResponse = await page.request.get("/api/v1/auth/me");
      expect(meResponse.status()).toBe(200);
      const me: components["schemas"]["Me"] = await meResponse.json();
      expect(me.user.id).toBe(result.approved_user_id);
      expect(me.user.status).toBe("active");
      expect(me.configuration.contexts).toHaveLength(2);
      expect(
        me.configuration.contexts.map((context) => context.area.code).sort(),
      ).toEqual(["COM", "STC"]);
      expect(
        me.configuration.contexts.find((context) => context.area.code === "COM")
          ?.role,
      ).toBe("administrator");
      expect(
        me.configuration.contexts.find((context) => context.area.code === "STC")
          ?.role,
      ).toBe("viewer");
      const com = me.configuration.contexts.find(
        (context) => context.area.code === "COM",
      )!;
      expect(me.capabilities).toHaveLength(1);
      expect(me.capabilities[0]).toMatchObject({
        user_id: result.approved_user_id,
        scope_id: com.scope_id,
        resource_id: null,
        capability: "accounts.read",
        delegable: false,
        effective_scope: "area",
      });
      await test.info().attach("AR-B02-result", {
        body: JSON.stringify({
          case_id: "AR-B02",
          request_id: result.id,
          account_id: result.approved_user_id,
          public_attempts: publicAttempts,
          admin_logins: 1,
          activated_applicant_normal_logins: 1,
          mailpit_messages: 2,
          activation: "accepted",
          activation_created_session: false,
          actual_me_roles_verified: ["COM:administrator", "STC:viewer"],
          actual_me_effective_grants: 1,
          prior_failed_run_public_attempts: 2,
          cumulative_public_attempts: (browserQA() ? 0 : 2) + publicAttempts,
        }),
        contentType: "application/json",
      });
    } finally {
      await admin.context.close();
    }
  });

  test("AR-B03 rechazar conserva historia sin cuenta invitacion ni correo adicional", async ({
    page,
    browser,
  }) => {
    test.setTimeout(100_000);
    fixture();
    expect(publicAttempts).toBe(2);
    const email = `qa-access-request-reject-${cohort}@acceptance.test`;
    const admin = await adminContext(browser, true);
    try {
      await submitAndVerify(page, email, false);
      await admin.page.setViewportSize({ width: 320, height: 844 });
      await admin.page.goto("/users?tab=access-requests");
      if (
        (await admin.page.locator("html").getAttribute("data-theme")) !== "dark"
      )
        await admin.page
          .getByRole("button", { name: "Activar tema oscuro", exact: true })
          .click();
      const dialog = await review(admin.page, email);
      await dialog
        .getByLabel("Motivo de la decisión (opcional, interno)", {
          exact: true,
        })
        .fill("Decisión sintética interna QA");
      const rejection = admin.page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          /\/users\/access-requests\/[^/]+\/reject$/.test(
            new URL(response.url()).pathname,
          ),
      );
      await dialog
        .getByRole("button", { name: "Rechazar solicitud", exact: true })
        .focus();
      await admin.page.keyboard.press("Enter");
      const rejected = await rejection;
      expect(rejected.status()).toBe(200);
      const result: components["schemas"]["AccessRequestDecisionResult"] =
        await rejected.json();
      expect(result).toMatchObject({
        status: "rejected",
        approved_area_ids: [],
        approved_user_id: null,
      });
      await expect(dialog).toContainText("Solicitud rechazada");
      await expect
        .poll(() =>
          admin.page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        )
        .toBe(true);
      await dialog.screenshot({
        path: test.info().outputPath("solicitud-rechazada-320-oscuro.png"),
      });
      const detail = await admin.page.request.get(
        `/api/v1/users/access-requests/${result.id}`,
      );
      expect(detail.status()).toBe(200);
      expect((await detail.json()).account).toBeNull();
      const directory = await admin.page.request.get("/api/v1/users", {
        params: { search: email },
      });
      expect(directory.status()).toBe(200);
      expect((await directory.json()).count).toBe(0);
      expect(accessRequestMessages(email)).toHaveLength(1);
      await admin.page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await admin.page
        .getByLabel("Estado de la solicitud", { exact: true })
        .selectOption("rejected");
      await expect(
        admin.page
          .locator(".access-requests-table tbody tr")
          .filter({ hasText: email }),
      ).toHaveCount(1);
      expect(publicAttempts).toBe(3);
      await test.info().attach("AR-B03-result", {
        body: JSON.stringify({
          case_id: "AR-B03",
          request_id: result.id,
          public_attempts: publicAttempts,
          prior_failed_run_public_attempts: 2,
          cumulative_public_attempts: (browserQA() ? 0 : 2) + publicAttempts,
          admin_logins: 1,
          memory_session_reused: true,
          account: null,
          mailpit_messages: 1,
        }),
        contentType: "application/json",
      });
    } finally {
      await admin.context.close();
      administrativeSession = undefined;
    }
  });
});
