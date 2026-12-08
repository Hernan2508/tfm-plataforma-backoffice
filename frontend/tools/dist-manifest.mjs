import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const source = process.env.INC001_SOURCE_FINGERPRINT;
if (!/^[a-f0-9]{64}$/.test(source || "")) {
  throw new Error(
    "Builder requires the exact frozen frontend source fingerprint",
  );
}
function collect(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink())
      throw new Error("No links in compiled artifacts");
    if (entry.isDirectory()) return collect(path);
    const bytes = readFileSync(path);
    return [
      {
        path: relative("dist", path).replaceAll("\\", "/"),
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    ];
  });
}
const files = collect("dist").sort((a, b) =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
);
if (!files.some((file) => file.path === "index.html")) {
  throw new Error("Compiled index.html missing");
}
mkdirSync("build-evidence", { recursive: true });
writeFileSync(
  "build-evidence/dist-manifest.json",
  JSON.stringify({
    version: 1,
    kind: "compiled-dist-in-builder-not-runtime-source-copy",
    frontend_source_sha256: source,
    build_command: "npm run build",
    files,
  }) + "\n",
);
