import { test, expect, type Locator } from "@playwright/test";
import { readFileSync } from "node:fs";
import { browserQA } from "../isolated-browser-context";
import { fillSecret } from "../sensitive";

async function emailBelowName(identity: Locator, email: string) {
  const contact = identity.locator(".master-responsible-email");
  await expect(contact).toHaveText(email);
  const name = (await identity.locator(":scope > span").first().boundingBox())!;
  const box = (await contact.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(name.y + name.height - 1);
  expect(
    await contact.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
  ).toBe(true);
}

test("Correos de responsables: lectura autorizada en tres maestras y presentación acotada", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  expect(browserQA()).toBeTruthy();
  const data = JSON.parse(readFileSync(process.env.INC001_FIXTURES!, "utf8"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/login");
  await page
    .getByLabel("Correo", { exact: true })
    .fill(data.profiles.master_owner.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    data.profiles.master_owner.password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      new URL(request.url()).pathname.includes("/responsibilities") &&
      request.method() !== "GET"
    )
      writes.push(request.method());
  });
  for (const kind of ["matriz_unica", "backs_agrupados", "personal"]) {
    const master = data.operational_masters[kind];
    const endpoint = `/api/v1/masters/${master.id}/responsibilities`;
    const response = await page.request.get(endpoint);
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.assignments.length).toBeGreaterThan(0);
    for (const assignment of body.assignments) {
      expect(Object.keys(assignment.responsible).sort()).toEqual([
        "display_name",
        "id",
      ]);
      if (assignment.assigned_by)
        expect(Object.keys(assignment.assigned_by).sort()).toEqual([
          "display_name",
          "id",
        ]);
      expect(assignment.responsible_email).toBe(
        data.profiles.master_owner.email,
      );
    }
    await page.goto(`/masters/${master.id}`);
    await page
      .getByRole("button", { name: /^(Gestionar|Ver) responsables$/ })
      .click();
    const dialog = page.getByRole("dialog", { name: /^Responsables de / });
    await expect(dialog.locator(".master-responsible-identity")).toHaveCount(
      body.assignments.length,
    );
    for (let index = 0; index < body.assignments.length; index++) {
      await emailBelowName(
        dialog.locator(".master-responsible-identity").nth(index),
        body.assignments[index].responsible_email,
      );
    }
    await page.screenshot({
      path: info.outputPath(`${kind}-responsible-email-real.png`),
      animations: "disabled",
    });
    await dialog.getByRole("button", { name: "Cerrar", exact: true }).click();
    if (kind !== "personal") continue;

    // Presentation-only variants. No account, designation or API storage is changed.
    const longEmail = `${"responsable.".repeat(5)}qa@${"equipo".repeat(7)}.test`;
    const variants = structuredClone(body);
    variants.assignments = [
      { ...body.assignments[0], responsible_email: longEmail },
      {
        ...body.assignments[0],
        id: "visual-null",
        responsible: {
          id: "visual-null",
          display_name: "Persona sin correo visible",
        },
        responsible_email: null,
      },
    ];
    await page.route(`**${endpoint}`, async (route) =>
      route.fulfill({ json: variants }),
    );
    await page.reload();
    await page
      .getByRole("button", { name: /^(Gestionar|Ver) responsables$/ })
      .click();
    await expect(dialog.locator(".master-responsible-identity")).toHaveCount(2);
    await emailBelowName(
      dialog.locator(".master-responsible-identity").first(),
      longEmail,
    );
    await expect(
      dialog
        .locator(".master-responsible-identity")
        .nth(1)
        .locator(".master-responsible-email"),
    ).toHaveCount(0);
    await page.screenshot({
      path: info.outputPath("responsible-email-visual-long-null-desktop.png"),
      animations: "disabled",
    });
    await dialog.getByRole("button", { name: "Cerrar", exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page
      .getByRole("button", { name: "Activar tema oscuro", exact: true })
      .click();
    await page
      .getByRole("button", { name: /^(Gestionar|Ver) responsables$/ })
      .click();
    await emailBelowName(
      dialog.locator(".master-responsible-identity").first(),
      longEmail,
    );
    const bounds = (await dialog.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(391);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(845);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await expect(
      dialog.getByRole("button", { name: "Cerrar", exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: info.outputPath(
        "responsible-email-visual-long-null-mobile-dark.png",
      ),
      animations: "disabled",
    });
    await page.unroute(`**${endpoint}`);
  }
  expect(writes).toEqual([]);
});
