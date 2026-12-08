import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { browserQA } from "../isolated-browser-context";
import { fillSecret } from "../sensitive";

test("Pretemporal: ZIP real, Ticket obligatorio y omisión de requerimientos vacíos", async ({
  page,
}) => {
  test.setTimeout(90000);
  expect(browserQA()).toBeTruthy();
  const data = JSON.parse(readFileSync(process.env.INC001_FIXTURES!, "utf8"));
  const archive = (valid: boolean) =>
    execFileSync(
      resolve("../../backend/.venv/Scripts/python.exe"),
      [
        "-c",
        "import io,zipfile,sys; b=io.BytesIO(); z=zipfile.ZipFile(b,'w'); z.writestr('synthetic.csv','Ticket,estado,requerimiento\\n'+sys.argv[1]+',Recepcionado,REQ-1\\nSYN-P,PENDIENTE,REQ-2\\nSYN-OMIT,PENDIENTE,   \\n'); z.close(); sys.stdout.buffer.write(b.getvalue())",
        valid ? "SYN-R" : "",
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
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
  await page.goto("/workloads/pretemporal");
  const before = await (
    await page.request.get("/api/v1/workloads/pretemporal")
  ).json();
  await page.getByRole("button", { name: "Subir ZIP", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "Cargar Pretemporal" });
  await modal.getByLabel("Archivo ZIP").setInputFiles({
    name: "synthetic-invalid.zip",
    mimeType: "application/zip",
    buffer: archive(false),
  });
  const invalidResponse = page.waitForResponse(
    (r) =>
      r.url().endsWith("/workloads/pretemporal") &&
      r.request().method() === "POST",
  );
  await modal
    .getByRole("button", { name: "Subir archivo", exact: true })
    .click();
  expect((await (await invalidResponse).json()).batch).toBeNull();
  await expect(
    modal.locator("summary").filter({ hasText: "Ticket es obligatorio." }),
  ).toBeVisible();
  const afterInvalid = await (
    await page.request.get("/api/v1/workloads/pretemporal")
  ).json();
  expect(afterInvalid.count).toBe(before.count);
  const valid = archive(true);
  await modal.getByLabel("Archivo ZIP").setInputFiles({
    name: "synthetic-valid.zip",
    mimeType: "application/zip",
    buffer: valid,
  });
  const uploaded = page.waitForResponse(
    (r) =>
      r.url().endsWith("/workloads/pretemporal") &&
      r.request().method() === "POST",
  );
  await modal
    .getByRole("button", { name: "Subir archivo", exact: true })
    .click();
  const receipt = await (await uploaded).json();
  expect(receipt.errors).toEqual([]);
  expect(receipt.records).toBe(3);
  expect(receipt.batch.omitted_records).toBe(1);
  expect(receipt.batch.counts).toEqual({
    recepcionados: 1,
    pendientes: 1,
    otros: 0,
  });
  await expect(modal).not.toBeVisible();
  await expect(page.getByText(/Se omitieron 1 registros con requerimiento vacío/)).toBeVisible();
  await expect(page.getByRole("cell", { name: "SYN-OMIT", exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("cell", { name: "SYN-R", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Pendientes/ }).click();
  await expect(
    page.getByRole("cell", { name: "SYN-P", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Ver registro 2" }).click();
  await expect(
    page.getByRole("dialog").getByText("requerimiento", { exact: true }),
  ).toBeVisible();
});
