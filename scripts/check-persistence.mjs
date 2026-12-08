// PA-ACC-001 / VT-ARQ-001: solo demostración, fixture propio y sin secretos en salida.
import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const require = createRequire(
  new URL("../tests/e2e/package.json", import.meta.url),
);
const { request } = require("@playwright/test");
const root = fileURLToPath(new URL("../", import.meta.url));
const path = new URL("../.env.persistence", import.meta.url);
const run = randomUUID().replaceAll("-", ""),
  email = "persist-" + run + "@tfm.test",
  password = randomBytes(32).toString("base64url");
// Nueva identidad por ejecución; se conservan todas las credenciales locales previas.
writeFileSync(
  path,
  "CHECK_PERSISTENCE_" +
    run +
    "_EMAIL=" +
    email +
    "\nCHECK_PERSISTENCE_" +
    run +
    "_PASSWORD=" +
    password +
    "\n",
  { flag: "a" },
);
const container = "tfm-inc001-local-backend-1",
  base = "http://localhost:15173";
const assert = (condition, label) => {
  if (!condition) throw new Error(label);
};
function docker(args, input = "") {
  return execFileSync("docker", args, {
    input,
    encoding: "utf8",
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 1024 * 1024,
  });
}
const source = readFileSync(
  new URL("./persistence-fixture.py", import.meta.url),
  "utf8",
);
let correlation;
const inspect = (action) =>
  JSON.parse(
    docker(
      ["exec", "-i", container, "python", "-c", source],
      JSON.stringify({
        action,
        email,
        correlation_id: correlation,
        ...(action === "setup" ? { password } : {}),
      }),
    ),
  );
async function call(client, method, route, data, status = 200) {
  let headers = { Origin: base };
  if (method !== "GET") {
    const csrf = await client.get(base + "/api/v1/auth/csrf");
    headers["X-CSRFToken"] = (await csrf.json()).csrf_token;
  }
  const r = await client.fetch(base + "/api/v1" + route, {
    method,
    data,
    headers,
  });
  if (route === "/auth/password-reset/request")
    correlation = r.headers()["x-correlation-id"];
  assert(r.status() === status, "Estado inesperado en persistencia: " + route);
  return status === 204 ? null : await r.json();
}
let clients = [],
  servicesNeedRestore = false;
try {
  inspect("setup");
  const first = await request.newContext(),
    second = await request.newContext(),
    anonymous = await request.newContext();
  clients = [first, second, anonymous];
  await call(first, "POST", "/auth/login", { email, password });
  const identity = await call(second, "POST", "/auth/login", {
    email,
    password,
  });
  await call(first, "POST", "/auth/sessions/revoke-all", undefined, 204);
  const revokedState = await second.storageState();
  const denied = await call(second, "GET", "/auth/me", undefined, 403);
  assert(
    denied.code === "not_authenticated",
    "Sesión no revocada antes de reinicio",
  );
  // La credencial revocada anterior se conserva en revokedState, solo en memoria.
  docker([
    "compose",
    "--project-name",
    "tfm-inc001-local",
    "--env-file",
    root + ".env",
    "--file",
    root + "compose.yaml",
    "--profile",
    "application",
    "stop",
    "mail-worker",
  ]);
  servicesNeedRestore = true;
  await call(anonymous, "POST", "/auth/password-reset/request", { email }, 202);
  const before = inspect("snapshot");
  assert(
    before.queued_mail + before.queued_recovery >= 1,
    "No quedó correo durable pendiente",
  );
  assert(before.revoked_sessions >= 2, "No constan sesiones revocadas");
  assert(
    process.env.TFM_PERSISTENCE_PWSH,
    "Falta ruta de PowerShell para reinicio acotado",
  );
  const output = execFileSync(
    process.env.TFM_PERSISTENCE_PWSH,
    [
      "-NoProfile",
      "-File",
      root + "scripts/verify-persistence.ps1",
      "-Environment",
      "development",
    ],
    { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  process.stdout.write(output);
  servicesNeedRestore = false;
  const after = inspect("snapshot");
  assert(
    before.id === after.id &&
      before.status === after.status &&
      before.scope_id === after.scope_id &&
      before.epoch === after.epoch,
    "Identidad/estado/ámbito/revocación alterados",
  );
  assert(
    JSON.stringify(before.grants) === JSON.stringify(after.grants),
    "Facultades alteradas tras reinicio",
  );
  assert(
    before.events.every((id) => after.events.includes(id)),
    "Auditoría anterior perdida",
  );
  assert(
    after.revoked_sessions >= before.revoked_sessions,
    "Registro de revocación perdido",
  );
  const revoked = await request.newContext({ storageState: revokedState });
  clients.push(revoked);
  const old = await call(revoked, "GET", "/auth/me", undefined, 403);
  assert(old.code === "not_authenticated", "Reinicio revivió sesión revocada");
  const fresh = await request.newContext();
  clients.push(fresh);
  const current = await call(fresh, "POST", "/auth/login", { email, password });
  assert(
    current.user.id === identity.user.id && current.user.status === "active",
    "Credencial/UUID no conservados",
  );
  assert(
    JSON.stringify(current.capabilities) ===
      JSON.stringify(identity.capabilities),
    "Login posterior cambió facultades",
  );
  let captured = false;
  for (let i = 0; i < 40; i++) {
    const inbox = await (
      await fetch("http://127.0.0.1:18025/api/v1/messages")
    ).json();
    if (inbox.messages.some((m) => m.To.some((to) => to.Address === email))) {
      captured = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert(captured, "Trabajador/Mailpit no recuperaron correo pendiente");
  await call(fresh, "POST", "/auth/logout", undefined, 204);
  console.log(
    "PA-ACC-001 / VT-ARQ-001 pasado: UUID, estado, facultades, credencial usable, auditoría y revocación persistentes; login posterior válido, cookie revocada denegada, outbox capturado tras reiniciar seis servicios de demostración.",
  );
} catch {
  console.error(
    "Persistencia funcional no completada; no se imprimen entradas, secretos ni cookies. Datos conservados.",
  );
  process.exitCode = 1;
} finally {
  if (servicesNeedRestore) {
    try {
      docker([
        "compose",
        "--project-name",
        "tfm-inc001-local",
        "--env-file",
        root + ".env",
        "--file",
        root + "compose.yaml",
        "--profile",
        "application",
        "start",
        "--wait",
        "postgres",
        "redis",
        "mailpit",
        "backend",
        "mail-worker",
        "frontend",
      ]);
    } catch {
      console.error(
        "Recuperación automática del entorno incompleta; revisar servicios propios.",
      );
      process.exitCode = 1;
    }
  }
  for (const client of clients) await client.dispose();
}
