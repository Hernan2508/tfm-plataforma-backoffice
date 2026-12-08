import { expect, type Page } from "@playwright/test";
import { fillSecret } from "./sensitive";

export type RefinementRole = "viewer" | "operator" | "supervisor" | "admin";
export type RefinementActor = {
  id: string;
  email: string;
  password: string;
  display_name: string;
};

export async function openRefinementActor(page: Page, actor: RefinementActor) {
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
}

export async function closeRefinementActor(page: Page) {
  const loggedOut = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/auth/logout" &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: /^Menú de / }).click();
  await page
    .getByRole("dialog", { name: "Mi cuenta", exact: true })
    .getByRole("button", { name: "Cerrar sesión", exact: true })
    .click();
  expect((await loggedOut).status()).toBe(204);
  await expect(
    page.getByRole("button", { name: "Entrar", exact: true }),
  ).toBeVisible();
}

// These expectations describe this cohort's explicit Grants, not universal role permissions.
export async function refinementAuthority(
  page: Page,
  masterId: string,
  role: RefinementRole,
) {
  const response = await page.request.get(`/api/v1/masters/${masterId}`);
  expect(response.status()).toBe(200);
  const detail = await response.json();
  const operations: string[] = detail.available_operations;
  expect(operations).toContain("masters.read");
  if (role === "viewer") {
    for (const operation of ["edit", "import", "structure", "publish"])
      expect(operations).not.toContain(`masters.${operation}`);
  } else {
    expect(operations).toContain("masters.edit");
    expect(operations).toContain("masters.import");
    if (role === "supervisor") {
      expect(operations).toContain("masters.structure");
      expect(operations).toContain("masters.publish");
    } else {
      expect(operations).not.toContain("masters.structure");
      expect(operations).not.toContain("masters.publish");
    }
  }
  return detail;
}

export async function refinementCapture(
  page: Page,
  outputPath: (name: string) => string,
  name: string,
  theme: string,
) {
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await page.evaluate(() => document.fonts.ready);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: outputPath(`${name}-${theme}.png`),
    animations: "disabled",
  });
}

export function refinementImpactEvidence(
  body: {
    master_id: string;
    draft_id: string;
    revision: number;
    coverage: string;
    consumer_count: number;
    dependency_count: number;
    incompatible_count: number;
    count: number;
    results: Array<{
      field_id: string;
      consumer_code: string;
      compatible: boolean;
    }>;
  },
  expected: {
    masterId: string;
    draftId: string;
    revision: number;
    fieldId: string;
  },
) {
  expect(body).toMatchObject({
    master_id: expected.masterId,
    draft_id: expected.draftId,
    revision: expected.revision,
    coverage: "registered_only",
    consumer_count: 51,
    dependency_count: 51,
    incompatible_count: 0,
    count: 51,
  });
  for (const dependency of body.results) {
    expect(dependency.field_id).toBe(expected.fieldId);
    expect(dependency.consumer_code).toContain("-consumidor-");
    expect(dependency.compatible).toBe(true);
  }
}

export function refinementPublicationEvidence(
  notice: {
    kind: string;
    master_context: {
      master_id: string;
      master_name: string;
      period: string;
      version_id: string;
    } | null;
    target_url: string | null;
  },
  expected: {
    masterId: string;
    masterName: string;
    period: string;
    versionId: string;
  },
) {
  expect(notice.master_context).toEqual({
    master_id: expected.masterId,
    master_name: expected.masterName,
    period: expected.period,
    version_id: expected.versionId,
  });
  expect(notice.target_url).toContain(
    `/masters/${expected.masterId}/versions/${expected.versionId}`,
  );
}
