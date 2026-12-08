import {
  test,
  expect,
  type Page,
  type APIRequestContext,
} from "@playwright/test";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  createAppContext,
  fillSecret,
  openNavigation,
  logoutFromMenu,
} from "../sensitive";

const fixturePath =
  process.env.INC001_FIXTURES || resolve(".fixtures/accounts.json");
type Account = {
  id: string;
  email: string;
  password: string;
  display_name: string;
};
const fixture:
  { profiles: Record<string, Account>; masters: string[] } | undefined =
  existsSync(fixturePath)
    ? JSON.parse(readFileSync(fixturePath, "utf8"))
    : undefined;
test.skip(
  !process.env.INC001_BASE_URL || !fixture,
  "Servicios y fixtures propios requeridos",
);

async function login(page: Page, account: Account) {
  await page.goto("/login");
  await page
    .getByRole("textbox", { name: "Correo", exact: true })
    .fill(account.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    account.password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
  await page.goto("/profile");
  await expect(
    page.getByRole("heading", { name: "Mi perfil", exact: true }),
  ).toBeVisible();
}
async function mutate(
  request: APIRequestContext,
  path: string,
  data: unknown = {},
) {
  const csrf = await request.get("/api/v1/auth/csrf");
  const { csrf_token } = await csrf.json();
  return request.post(`/api/v1${path}`, {
    data,
    headers: { "X-CSRFToken": csrf_token },
  });
}

test("PA-ACC-007 VT-ARQ-004 cuenta sin facultades accede solo a perfil", async ({
  page,
}) => {
  await login(page, fixture!.profiles.empty);
  await expect(
    page.getByText("No tienes facultades asignadas.", { exact: false }),
  ).toBeVisible();
  const nav = await openNavigation(page);
  await expect(
    nav.getByRole("link", { name: "Mi perfil", exact: true }),
  ).toBeVisible();
  for (const label of ["Cuentas", "Facultades", "Catálogo", "Auditoría"])
    await expect(
      nav.getByRole("link", { name: label, exact: true }),
    ).toHaveCount(0);
  await expect(
    nav.getByRole("button", { name: "Maestras", exact: true }),
  ).toHaveCount(0);
  const response = await page.request.get("/api/v1/users");
  expect(response.status()).toBe(403);
});

test("PA-ACC-007 CA-ACC-006 administrador de cuentas no ve maestras", async ({
  page,
}) => {
  await login(page, fixture!.profiles.admin);
  await expect(
    (await openNavigation(page)).getByRole("link", { name: "Catálogo" }),
  ).toHaveCount(0);
  const response = await page.request.get("/api/v1/masters");
  expect(response.status()).toBe(200);
  expect((await response.json()).results).toEqual([]);
});

test("PA-ACC-006 PA-ACC-010 VT-ARQ-006 filtro Todos no filtra por estado vacío", async ({
  page,
}) => {
  await login(page, fixture!.profiles.admin);
  await (
    await openNavigation(page)
  )
    .getByRole("link", { name: "Cuentas", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Cuentas", exact: true }),
  ).toBeVisible();
  await page.getByLabel("Estado", { exact: true }).selectOption("inactive");
  const inactiveResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === "/api/v1/users" &&
      url.searchParams.get("status") === "inactive"
    );
  });
  await page.getByRole("button", { name: "Buscar", exact: true }).click();
  expect((await inactiveResponse).status()).toBe(200);
  await page.getByLabel("Estado", { exact: true }).selectOption("");
  const responsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === "/api/v1/users" &&
      response.request().method() === "GET" &&
      url.searchParams.get("status") !== "inactive"
    );
  });
  await page.getByRole("button", { name: "Buscar", exact: true }).click();
  const response = await responsePromise;
  expect(response.status()).toBe(200);
  expect(new URL(response.url()).searchParams.has("status")).toBe(false);
  await expect(
    page.getByRole("table", { name: "Cuentas autorizadas" }),
  ).toBeVisible();
  await expect(
    page.getByRole("cell", {
      name: fixture!.profiles.reader.email,
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("cell", {
      name: fixture!.profiles.inactive.email,
      exact: true,
    }),
  ).toBeVisible();
});

test("PA-ACC-007 CA-ACC-005 recurso ajeno indistinguible de inexistente", async ({
  page,
}) => {
  await login(page, fixture!.profiles.admin);
  const foreign = await page.request.get(
    `/api/v1/users/${fixture!.profiles.outsider.id}`,
  );
  const missing = await page.request.get(
    "/api/v1/users/00000000-0000-4000-8000-000000000000",
  );
  expect(foreign.status()).toBe(404);
  expect(missing.status()).toBe(404);
  const a = await foreign.json(),
    b = await missing.json();
  expect(a.code).toBe(b.code);
  expect(a.message).toBe(b.message);
});

test("PA-ACC-002 CA-ACC-002 logout retira información privada y no cierra otro navegador", async ({
  browser,
}) => {
  const first = await createAppContext(browser);
  const second = await createAppContext(browser);
  try {
    const a = await first.newPage(),
      b = await second.newPage();
    await login(a, fixture!.profiles.reader);
    await login(b, fixture!.profiles.reader);
    await logoutFromMenu(a);
    await expect(
      a.getByRole("heading", { name: "Inicia sesión" }),
    ).toBeVisible();
    await expect(
      a.getByText(fixture!.profiles.reader.email, { exact: true }),
    ).toHaveCount(0);
    expect((await first.request.get("/api/v1/auth/me")).status()).toBe(403);
    expect((await second.request.get("/api/v1/auth/me")).status()).toBe(200);
  } finally {
    await first.close();
    await second.close();
  }
});

test("PA-ACC-008 CA-ACC-002 cierre global deniega dos navegadores", async ({
  browser,
}) => {
  const first = await createAppContext(browser);
  const second = await createAppContext(browser);
  try {
    const a = await first.newPage(),
      b = await second.newPage();
    await login(a, fixture!.profiles.editor);
    await login(b, fixture!.profiles.editor);
    await a.goto("/security");
    await a.locator(".own-sessions-revoke-all > summary").click();
    await a.getByLabel("Confirmo el cierre de todas mis sesiones").check();
    await a
      .getByRole("button", { name: "Cerrar todas mis sesiones", exact: true })
      .click();
    await expect(
      a.getByRole("heading", { name: "Inicia sesión" }),
    ).toBeVisible();
    expect((await first.request.get("/api/v1/auth/me")).status()).toBe(403);
    expect((await second.request.get("/api/v1/auth/me")).status()).toBe(403);
    await b.reload();
    await expect(
      b.getByRole("heading", { name: "Inicia sesión" }),
    ).toBeVisible();
    await expect(
      b.getByText(fixture!.profiles.editor.email, { exact: true }),
    ).toHaveCount(0);
  } finally {
    await first.close();
    await second.close();
  }
});

test("PA-ACC-009 CA-ACC-003 sesión válida no permite mutación sin CSRF", async ({
  page,
}) => {
  await login(page, fixture!.profiles.empty);
  const response = await page.request.post("/api/v1/auth/sessions/revoke-all", {
    data: {},
  });
  expect(response.status()).toBe(403);
  expect((await response.json()).code).toBe("csrf_failed");
  expect((await page.request.get("/api/v1/auth/me")).status()).toBe(200);
});

test("PA-ACC-007 CA-ACC-006 autorizador sin lectura de cuentas rechaza destinatario ajeno", async ({
  page,
}) => {
  await login(page, fixture!.profiles.authorizer);
  const nav = await openNavigation(page);
  await expect(
    nav.getByRole("link", { name: "Cuentas", exact: true }),
  ).toHaveCount(0);
  await nav.getByRole("link", { name: "Facultades", exact: true }).click();
  await expect(
    page.getByLabel("Identificador de cuenta autorizada"),
  ).toBeVisible();
  const response = await mutate(page.request, "/capability-grants", {
    user_id: fixture!.profiles.outsider.id,
    scope_id: (await (await page.request.get("/api/v1/auth/me")).json()).user
      .scope_id,
    resource_id: fixture!.masters[0],
    capability: "masters.read",
    delegable: false,
    reason: "Intento browser sintético fuera de ámbito",
  });
  expect(response.status()).toBe(404);
});

test("PA-ACC-010 VT-ARQ-006 renovación de sesión conserva edición sin guardar", async ({
  page,
}) => {
  await login(page, fixture!.profiles.admin);
  await page.goto(`/users/${fixture!.profiles.reader.id}`);
  const field = page.getByRole("textbox", {
    name: "Nombre visible",
    exact: true,
  });
  await expect(field).toBeVisible();
  await field.fill("Edición sintética todavía sin guardar");
  const activity = await mutate(page.request, "/auth/activity");
  expect(activity.status()).toBe(204);
  const refreshed = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/v1/auth/me",
  );
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  expect((await refreshed).status()).toBe(200);
  await page.waitForLoadState("networkidle");
  await expect(field).toHaveValue("Edición sintética todavía sin guardar");
  const record = await page.request.get(
    `/api/v1/users/${fixture!.profiles.reader.id}`,
  );
  expect((await record.json()).display_name).toBe(
    fixture!.profiles.reader.display_name,
  );
});
