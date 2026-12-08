import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { browserQA } from "../isolated-browser-context";
import { fillSecret } from "../sensitive";

test("Cargas: API real conserva origen y descarga CSV individuales y ZIP equivalentes", async ({
  page,
}, info) => {
  test.setTimeout(90000);
  const qa = browserQA();
  expect(qa).toBeTruthy();
  const fixturePath = process.env.INC001_WORKLOAD_FIXTURE!;
  expect(
    resolve(fixturePath)
      .replaceAll("\\", "/")
      .startsWith(`${qa!.workspace.replaceAll("\\", "/")}/`),
  ).toBe(true);
  const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
  expect(fixture.synthetic).toBe(true);
  const archiveName = `synthetic-workloads-wire-${randomUUID()}.zip`;
  const python = resolve(
    info.config.rootDir,
    "../../../backend/.venv/Scripts/python.exe",
  );
  const csv = [
    "Ticket,estado,requerimiento,Quiebre,ClienteNombre,Extra",
    "SYN-W-1,Recepcionado,REQ-1,BACK-A,Synthetic,",
    "SYN-W-1,Recepcionado,REQ-2, BACK-A ,=1+1,exact",
    "SYN-W-3,Recepcionado,REQ-4,BACK-B,Synthetic,",
    "SYN-W-4,Recepcionado,REQ-5,BACK-X,Synthetic,",
    "SYN-W-5,Recepcionado,REQ-6,BACK-C,Synthetic,",
    "SYN-W-6,Recepcionado,REQ-7,BACK-D,Synthetic,",
    "",
  ].join("\n");
  const archive = execFileSync(
    python,
    [
      "-c",
      "import io,sys,zipfile; b=io.BytesIO(); z=zipfile.ZipFile(b,'w'); z.writestr(sys.argv[1],sys.stdin.buffer.read()); z.close(); sys.stdout.buffer.write(b.getvalue())",
      archiveName.replace(/\.zip$/, ".csv"),
    ],
    { input: csv, stdio: ["pipe", "pipe", "pipe"] },
  );
  await page.goto("/login");
  await page.getByLabel("Correo", { exact: true }).fill(fixture.actor.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    fixture.actor.password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
  const batchPosts: unknown[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname.endsWith("/workloads/batches")
    )
      batchPosts.push(request.postDataJSON());
  });
  const batchCountBefore = await page.request.get(
    `${qa!.base_url}/api/v1/workloads/batches`,
  );
  expect(batchCountBefore.status()).toBe(200);
  const before = await batchCountBefore.json();
  await page.goto("/workloads/pretemporal");
  await page.getByRole("button", { name: "Subir ZIP", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Cargar Pretemporal" });
  await dialog.getByLabel("Archivo ZIP", { exact: true }).setInputFiles({
    name: archiveName,
    mimeType: "application/zip",
    buffer: archive,
  });
  const uploaded = page.waitForResponse(
    (response) =>
      response.url().endsWith("/workloads/pretemporal") &&
      response.request().method() === "POST",
  );
  await dialog
    .getByRole("button", { name: "Subir archivo", exact: true })
    .click();
  const upload = await uploaded;
  expect(upload.status()).toBe(200);
  const uploadBody = await upload.json();
  expect(uploadBody.errors).toEqual([]);
  expect(uploadBody.records).toBe(6);
  expect(uploadBody.batch.omitted_records).toBe(0);
  expect(uploadBody.batch.counts).toEqual({
    recepcionados: 6,
    pendientes: 0,
    otros: 0,
  });
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Clasificación del ZIP" }),
  ).toHaveCount(0);
  expect(batchPosts).toEqual([]);
  await page.goto("/workloads/reports");
  await expect(page.getByRole("button", { name: /Generar|Subir/ })).toHaveCount(
    0,
  );
  const details = page.locator("details.workload-batch").filter({
    has: page.locator(":scope > summary").filter({ hasText: archiveName }),
  });
  await expect(details).toHaveCount(1);
  await expect(details).not.toHaveAttribute("open");
  const classificationResponse = page.waitForResponse(
    (response) =>
      response
        .url()
        .endsWith(`/pretemporal/${uploadBody.batch.id}/classification`) &&
      response.request().method() === "GET",
  );
  await details.locator(":scope > summary").click();
  const response = await classificationResponse;
  expect(response.status()).toBe(200);
  const classification = await response.json();
  expect(classification.reason).toBeNull();
  expect(classification.source.id).toBe(fixture.source.id);
  expect(classification.source.sha256).toBe(fixture.source.sha256);
  expect(classification.counts).toEqual({
    com: 3,
    non_com: 1,
    unmatched: 1,
    ambiguous: 1,
  });
  expect(classification.received_counts).toEqual({
    com: 3,
    non_com: 1,
    unmatched: 1,
    ambiguous: 1,
  });
  expect(classification.eligible_count).toBe(3);
  expect(classification.can_generate).toBe(true);
  await expect(
    details.locator(".workload-classification-counts dd"),
  ).toHaveText(["3", "1", "1", "1"]);
  await expect(
    details.getByText("3 recepcionados COM · 2 backs", { exact: true }),
  ).toBeVisible();
  expect(
    classification.groups.map((group: { name: string }) => group.name),
  ).toEqual(["BACK-A", "BACK-D"]);
  for (const group of classification.groups)
    expect(Object.keys(group).sort()).toEqual([
      "filename",
      "id",
      "name",
      "record_count",
    ]);
  expect(batchPosts).toEqual([]);
  const batchCountAfterView = await page.request.get(
    `${qa!.base_url}/api/v1/workloads/batches`,
  );
  expect(batchCountAfterView.status()).toBe(200);
  expect((await batchCountAfterView.json()).count).toBe(before.count);
  await details.screenshot({
    path: info.outputPath("workload-real-classification.png"),
  });
  let generationStatus = 0;
  let batch:
    | { id: string; source: unknown; record_count: number; groups: unknown[] }
    | undefined;
  const files: Record<string, string> = {};
  for (const group of classification.groups) {
    const back = details.locator("details.workload-back").filter({
      has: page.locator(":scope > summary").filter({ hasText: group.name }),
    });
    await expect(back).not.toHaveAttribute("open");
    await back.locator(":scope > summary").click();
    const generated = batch
      ? undefined
      : page.waitForResponse(
          (item) =>
            item.url().endsWith("/workloads/batches") &&
            item.request().method() === "POST",
        );
    const downloadEvent = page.waitForEvent("download");
    await back
      .getByRole("button", {
        name: `Descargar CSV de ${group.name}`,
        exact: true,
      })
      .click();
    if (generated) {
      const generation = await generated;
      generationStatus = generation.status();
      expect(generationStatus).toBe(201);
      const result = await generation.json();
      expect(result.reused).toBe(false);
      batch = result.batch;
      expect(batch!.record_count).toBe(3);
      expect(batch!.groups).toEqual(classification.groups);
      expect(batch!.source).toEqual(classification.source);
    }
    const download = await downloadEvent;
    expect(download.suggestedFilename()).toBe(group.filename);
    files[group.filename] = readFileSync((await download.path())!).toString(
      "base64",
    );
  }
  const zipEvent = page.waitForEvent("download");
  await details
    .getByRole("button", { name: "Descargar todos los CSV", exact: true })
    .click();
  const downloadedZip = readFileSync((await (await zipEvent).path())!);
  expect(batchPosts).toEqual([
    { load_id: uploadBody.batch.id, source: classification.source },
  ]);
  const batchCountAfterDownload = await page.request.get(
    `${qa!.base_url}/api/v1/workloads/batches`,
  );
  expect(batchCountAfterDownload.status()).toBe(200);
  expect((await batchCountAfterDownload.json()).count).toBe(before.count + 1);
  const measured = JSON.parse(
    execFileSync(
      python,
      [
        "-c",
        [
          "import sys,json,base64,io,csv,zipfile",
          "v=json.load(sys.stdin); z=zipfile.ZipFile(io.BytesIO(base64.b64decode(v['zip'])))",
          "assert sorted(z.namelist())==sorted(v['files'])",
          "rows=[]",
          "for name,data in v['files'].items():",
          " content=base64.b64decode(data); assert z.read(name)==content",
          " table=list(csv.reader(io.StringIO(content.decode('utf-8-sig'))))",
          " assert table[0]==['Ticket','estado','requerimiento','Quiebre','ClienteNombre','Extra']",
          " rows.extend(table[1:])",
          "assert len(rows)==3 and all(len(row)==6 for row in rows)",
          "assert sum(row[0]=='SYN-W-1' for row in rows)==2",
          "assert any(row[3:] == [' BACK-A ',\"'=1+1\",'exact'] for row in rows)",
          "assert not any(row[0] in ['SYN-W-2','SYN-W-3','SYN-W-4','SYN-W-5','SYN-W-OMIT'] for row in rows)",
          "print(json.dumps({'groups':len(z.namelist()),'rows':len(rows),'columns':6,'duplicate_ticket_preserved':True,'csv_zip_identical':True,'formula_neutralized':True}))",
        ].join("\n"),
      ],
      {
        input: JSON.stringify({ files, zip: downloadedZip.toString("base64") }),
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      },
    ),
  );
  await details.screenshot({
    path: info.outputPath("workload-real-generated-files.png"),
  });
  await info.attach("workload-real-wire-verification", {
    body: JSON.stringify({
      ...measured,
      imported: 6,
      omitted: 0,
      received_com: 3,
      source_provenance_matches: true,
      generation_status: generationStatus,
      view_batch_writes: 0,
      download_batch_writes: batchPosts.length,
    }),
    contentType: "application/json",
  });
});
