import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";

type BrowserQA = {
  id: string;
  project: string;
  workspace: string;
  base_url: string;
  backend_image: string;
  frontend_image: string;
  contract_sha256: string;
};

let verified: BrowserQA | undefined;
const normalized = (path: string) =>
  resolve(path).replaceAll("\\", "/").toLowerCase();

/** Fresh, isolated browser campaign. Never authorizes an existing demo/QA. */
export function browserQA(): BrowserQA | undefined {
  const contextFile = process.env.INC001_BROWSER_QA_CONTEXT;
  if (!contextFile) return undefined;
  if (verified) return verified;
  const data = JSON.parse(readFileSync(contextFile, "utf8")) as BrowserQA;
  const root = `E:/Maestria/TFM/.local-runtime/qa/${data.id}`;
  if (
    !/^[a-f0-9]{12}$/.test(data.id) ||
    data.id === "63356fc05c24" ||
    data.project !== `tfm-browser-qa-${data.id}` ||
    normalized(data.workspace) !== normalized(root) ||
    normalized(contextFile) !== normalized(`${root}/browser-context.json`) ||
    normalized(realpathSync(root)) !== normalized(root) ||
    data.base_url !== "http://127.0.0.1:15178" ||
    process.env.INC001_BASE_URL !== data.base_url ||
    process.env.INC001_MAILPIT_URL ||
    !/^sha256:[a-f0-9]{64}$/.test(data.backend_image) ||
    !/^sha256:[a-f0-9]{64}$/.test(data.frontend_image) ||
    process.env.INC001_QA_BACKEND_IMAGE !== data.backend_image
  )
    throw new Error(
      "Browser QA context does not identify an isolated candidate",
    );
  const fixture = process.env.INC001_FIXTURES || "";
  if (!normalized(fixture).startsWith(normalized(`${root}/fixtures`) + "/"))
    throw new Error(
      "Browser fixtures must belong to the new isolated candidate",
    );
  for (const file of [
    resolve(process.cwd(), "../../contracts/access.openapi.json"),
    `${root}/contracts/access.openapi.json`,
  ]) {
    if (
      createHash("sha256").update(readFileSync(file)).digest("hex") !==
      data.contract_sha256
    )
      throw new Error("Browser QA contract differs from the candidate source");
  }
  for (const service of ["backend", "frontend"] as const) {
    const result = execFileSync(
      "docker",
      [
        "inspect",
        "--format",
        '{{.Image}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}',
        `${data.project}-${service}-1`,
      ],
      { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 10_000 },
    ).trim();
    if (result !== `${data[`${service}_image`]}|${data.project}|${service}`)
      throw new Error("Browser QA container image or ownership differs");
  }
  verified = data;
  return verified;
}

export function assertBrowserFixtureLocation(file: string): void {
  if (browserQA()) return;
  if (
    process.env.INC001_BASE_URL !== "http://127.0.0.1:15176" ||
    !/^E:\/Maestria\/TFM\/\.local-runtime\/qa\/63356fc05c24\/fixtures\//i.test(
      file.replaceAll("\\", "/"),
    )
  )
    throw new Error(
      "Historical QA requires its exact existing URL and fixture path",
    );
}

export function assertBrowserContract(legacyHash: string): void {
  if (browserQA()) return;
  const actual = createHash("sha256")
    .update(
      readFileSync(
        resolve(process.cwd(), "../../contracts/access.openapi.json"),
      ),
    )
    .digest("hex");
  if (actual !== legacyHash)
    throw new Error("Historical browser contract changed");
}
