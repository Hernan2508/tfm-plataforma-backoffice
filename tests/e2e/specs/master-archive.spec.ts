import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { browserQA } from "../isolated-browser-context";
import { fillSecret } from "../sensitive";

test("Retiro de fuentes y versiones conserva historia y modal compacto en ambas matrices", async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  const context = browserQA();
  expect(context?.project).toBe("tfm-browser-qa-9d4c3a71b862");
  const fixture = JSON.parse(
    readFileSync(process.env.INC001_FIXTURES!, "utf8"),
  );
  const archive = JSON.parse(
    readFileSync(process.env.INC001_ARCHIVE_FIXTURES!, "utf8"),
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
      (c) => c.name === "tfm_csrftoken",
    )!.value,
  };
  for (const master of archive.masters) {
    const mobile = master.kind === "backs_agrupados";
    if (mobile) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page
        .getByRole("button", { name: "Activar tema oscuro", exact: true })
        .click();
    }
    const root = `/api/v1/masters/${master.id}`;
    for (const target of [
      { kind: "sources", id: master.source_id, title: "Eliminar archivo" },
      { kind: "versions", id: master.version_id, title: "Eliminar versión" },
    ]) {
      const path = `${root}/${target.kind}/${target.id}`;
      const rowsBefore = await (await page.request.get(`${path}/rows`)).json();
      await page.goto(`/masters/${master.id}`);
      const row = page
        .getByRole("row")
        .filter({
          has: page.locator(
            `a[href="/masters/${master.id}/${target.kind}/${target.id}/view"]`,
          ),
        });
      const trigger = row.getByRole("button", {
        name: target.title,
        exact: true,
      });
      await trigger.scrollIntoViewIfNeeded();
      await trigger.click();
      const dialog = page.getByRole("dialog", {
        name: target.title,
        exact: true,
      });
      const submit = dialog.getByRole("button", {
        name: target.title,
        exact: true,
      });
      await expect(
        dialog.getByText("Septiembre 2026", { exact: true }),
      ).toBeVisible();
      await dialog
        .getByLabel("Escribe ELIMINAR para confirmar", { exact: true })
        .fill("ELIMINAR");
      await expect(submit).toBeDisabled();
      await dialog
        .getByLabel("Motivo de eliminación", { exact: true })
        .fill("Corrección sintética del mes de septiembre");
      await expect(submit).toBeEnabled();
      let writes = 0;
      const listener = (request: import("@playwright/test").Request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname === `${path}/archive`
        )
          writes++;
      };
      page.on("request", listener);
      await dialog
        .getByRole("button", { name: "Cancelar", exact: true })
        .click();
      await expect(dialog).toHaveCount(0);
      expect(writes).toBe(0);
      expect(await (await page.request.get(`${path}/rows`)).json()).toEqual(
        rowsBefore,
      );
      await trigger.click();
      await dialog
        .getByLabel("Motivo de eliminación", { exact: true })
        .fill("Corrección sintética del mes de septiembre");
      await dialog
        .getByLabel("Escribe ELIMINAR para confirmar", { exact: true })
        .fill("ELIMINAR");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(submit).toBeEnabled();
      const bounds = (await dialog.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.y).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(
        page.viewportSize()!.width,
      );
      expect(bounds.height).toBeLessThan(mobile ? 810 : 650);
      const button = (await submit.boundingBox())!;
      expect(button.height).toBeGreaterThanOrEqual(44);
      expect(button.y + button.height).toBeLessThanOrEqual(
        page.viewportSize()!.height,
      );
      await page.screenshot({
        path: info.outputPath(`${master.kind}-${target.kind}-archive.png`),
        animations: "disabled",
      });
      const done = page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === `${path}/archive` &&
          r.request().method() === "POST",
      );
      await submit.click();
      expect((await done).status()).toBe(204);
      await expect(dialog).toHaveCount(0);
      await expect(row).toHaveCount(0);
      expect(writes).toBe(1);
      expect(await (await page.request.get(`${path}/rows`)).json()).toEqual(
        rowsBefore,
      );
      page.off("request", listener);
      await page.emulateMedia({ reducedMotion: "no-preference" });
    }
    await expect(
      page.locator(`a[href="/masters/${master.id}/drafts/${master.draft_id}"]`),
    ).toHaveCount(0);
    const masterNow = await (await page.request.get(root)).json();
    const replacement = await page.request.post(`${root}/drafts`, {
      headers,
      data: { expected_revision: masterNow.revision, period: "2026-09" },
    });
    expect(replacement.status()).toBe(201);
    expect((await replacement.json()).period).toBe("2026-09");
  }
});
