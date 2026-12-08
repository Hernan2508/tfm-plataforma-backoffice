import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { browserQA } from "../isolated-browser-context";
import { fillSecret } from "../sensitive";

test("Papelera de ambas matrices confirma palabra cancela y protege revisión real", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  expect(
    browserQA(),
    "Only the new synthetic candidate may run destructive checks",
  ).toBeTruthy();
  const fixture = JSON.parse(
    readFileSync(process.env.INC001_FIXTURES!, "utf8"),
  );
  const actor = fixture.profiles.master_owner;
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
  const headers = {
    "X-CSRFToken": (await page.context().cookies()).find(
      (cookie) => cookie.name === "tfm_csrftoken",
    )!.value,
  };
  const evidence = [];
  for (const kind of ["matriz_unica", "backs_agrupados"]) {
    if (kind === "backs_agrupados") {
      await page.setViewportSize({ width: 390, height: 844 });
      await page
        .getByRole("button", { name: "Activar tema oscuro", exact: true })
        .click();
    }
    const master = fixture.operational_masters[kind];
    const root = `/api/v1/masters/${master.id}`;
    const detail = await (await page.request.get(root)).json();
    expect(detail.can_discard_draft).toBe(true);
    const sourcesBefore = await (
      await page.request.get(`${root}/sources`)
    ).json();
    const versionsBefore = await (
      await page.request.get(`${root}/versions`)
    ).json();
    const created = await page.request.post(`${root}/drafts`, {
      headers,
      data: { expected_revision: detail.revision, period: "2026-11" },
    });
    expect(created.status()).toBe(201);
    const draft = await created.json();
    const draftPath = `${root}/drafts/${draft.id}`;
    await page.goto(`/masters/${master.id}`);
    await page
      .locator('.master-year-group > summary[aria-label^="2026 ·"]')
      .click();
    await expect(page.locator(".master-month-group")).toHaveCount(0);
    const row = page.getByRole("row").filter({
      has: page.locator(`a[href="/masters/${master.id}/drafts/${draft.id}"]`),
    });
    const trash = row.getByRole("button", {
      name: "Descartar borrador",
      exact: true,
    });
    await trash.scrollIntoViewIfNeeded();
    await expect(trash).toBeVisible();
    let discardWrites = 0;
    const listener = (request: import("@playwright/test").Request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname === `${draftPath}/discard`
      )
        discardWrites++;
    };
    page.on("request", listener);
    await trash.click();
    const dialog = page.getByRole("dialog", {
      name: "Descartar borrador",
      exact: true,
    });
    const confirm = dialog.getByRole("button", {
      name: "Descartar borrador",
      exact: true,
    });
    const input = dialog.getByLabel("Escribe DESCARTAR para confirmar", {
      exact: true,
    });
    await expect(dialog.getByText(master.name, { exact: false })).toBeVisible();
    await expect(confirm).toBeDisabled();
    await input.fill("descartar");
    await expect(confirm).toBeDisabled();
    await input.fill("DESCARTAR");
    await expect(confirm).toBeEnabled();
    const bounds = (await dialog.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );
    expect((await confirm.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({
      path: info.outputPath(`${kind}-discard-modal.png`),
      animations: "disabled",
    });
    await dialog.getByRole("button", { name: "Cancelar", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(discardWrites).toBe(0);
    expect((await page.request.get(draftPath)).status()).toBe(200);
    await trash.click();
    await input.fill("DESCARTAR");
    // Another real request advances the revision while the confirmation is open.
    const advanced = await page.request.post(`${draftPath}/rows`, {
      headers,
      data: { expected_revision: draft.revision, values: {} },
    });
    expect(advanced.status()).toBe(201);
    const rejected = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `${draftPath}/discard` &&
        response.request().method() === "POST",
    );
    await confirm.click();
    expect((await rejected).status()).toBe(409);
    await expect(
      dialog.getByText(
        "El registro cambió o ya no está disponible. Cierra este cuadro y actualiza la página.",
      ),
    ).toBeVisible();
    await expect(confirm).toBeDisabled();
    expect((await page.request.get(draftPath)).status()).toBe(200);
    await dialog.getByRole("button", { name: "Cancelar", exact: true }).click();
    await page.reload();
    await page
      .locator('.master-year-group > summary[aria-label^="2026 ·"]')
      .click();
    await expect(page.locator(".master-month-group")).toHaveCount(0);
    await trash.scrollIntoViewIfNeeded();
    await trash.click();
    await input.fill("DESCARTAR");
    const discarded = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `${draftPath}/discard` &&
        response.request().method() === "POST",
    );
    await confirm.click();
    expect((await discarded).status()).toBe(204);
    await expect(dialog).toHaveCount(0);
    await expect(row).toHaveCount(0);
    expect(discardWrites).toBe(2); // One real conflict, one accepted mutation.
    expect((await page.request.get(draftPath)).status()).toBe(404);
    expect(await (await page.request.get(`${root}/sources`)).json()).toEqual(
      sourcesBefore,
    );
    expect(await (await page.request.get(`${root}/versions`)).json()).toEqual(
      versionsBefore,
    );
    page.off("request", listener);
    evidence.push({
      matrix: kind,
      cancellation: true,
      exactWord: true,
      staleRevision: 409,
      discarded: 204,
      originalAndPublishedPreserved: true,
    });
  }
  await info.attach("discard-matrices-summary", {
    body: JSON.stringify(evidence),
    contentType: "application/json",
  });
});
