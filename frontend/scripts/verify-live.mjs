// Real application client against Vite + Django. Synthetic records are retained.
// Credentials are supplied only through process environment; never print them.
import { readFile } from "node:fs/promises";
import ts from "typescript";
const code = ts.transpileModule(
  await readFile(
    new URL("../src/shared/api/accessClient.ts", import.meta.url),
    "utf8",
  ),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  },
).outputText;
const { ApiClient, ApiError } = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const base = process.env.TFM_FRONTEND_BASE_URL ?? "http://127.0.0.1:15173";
const email = process.env.TFM_FRONTEND_TEST_EMAIL;
const password = process.env.TFM_FRONTEND_TEST_PASSWORD;
if (!email?.endsWith(".test") || !password)
  throw new Error(
    "Se requiere una cuenta sintética autorizada mediante variables de proceso.",
  );
const cookies = new Map();
let checks = 0;
const client = new ApiClient(async (path, options) => {
  const headers = new Headers(options.headers);
  headers.set("Cookie", [...cookies].map(([k, v]) => k + "=" + v).join("; "));
  headers.set("Origin", base);
  const response = await fetch(new URL(path, base), {
    ...options,
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  for (const value of response.headers.getSetCookie()) {
    const pair = value.split(";")[0];
    const pos = pair.indexOf("=");
    cookies.set(pair.slice(0, pos), pair.slice(pos + 1));
  }
  checks++;
  return response;
});
let signedIn = false;
try {
  const me = await client.login({ email, password });
  signedIn = true;
  await client.me();
  await client.activity();
  const scope = me.user.scope_id;
  const users = await client.users("?page=1");
  if (!users.results.length)
    throw new Error("La consulta sin filtros no muestra cuentas autorizadas.");
  await client.grants("?page=1");
  await client.masters();
  await client.events("?page=1");
  const user = await client.createUser({
    display_name: "Prueba frontend sintética",
    email: `frontend-smoke-${Date.now()}@tfm.test`,
    scope_id: scope,
  });
  await client.user(user.id);
  await client.updateUser(user.id, { display_name: "Prueba frontend editada" });
  const source = me.capabilities.find(
    (g) =>
      g.capability === "masters.read" && g.delegable && g.scope_id === scope,
  );
  if (!source)
    throw new Error(
      "Se requiere lectura de maestra delegable para comprobar concesiones.",
    );
  const grant = await client.grant({
    user_id: user.id,
    scope_id: scope,
    resource_id: source.resource_id,
    capability: source.capability,
    delegable: false,
    reason: "Verificación real del cliente frontend",
  });
  await client.revokeGrant(grant.id, {
    reason: "Verificación real de revocación frontend",
  });
  await client.userAction(user.id, "invitations/resend", {
    reason: "Verificación real de invitación frontend",
  });
  await client.userAction(user.id, "sessions/revoke-all", {
    reason: "Verificación real de sesiones frontend",
  });
  await client.userAction(user.id, "deactivate", {
    reason: "Verificación real de desactivación frontend",
  });
  const reactivated = await client.userAction(user.id, "reactivate", {
    reason: "Verificación real de reactivación frontend",
  });
  if (reactivated.status !== "pending" || reactivated.id !== user.id)
    throw new Error("Reactivación incompatible con el contrato.");
  await client.logout();
  signedIn = false;
  client.clear();
  try {
    await client.me();
    throw new Error("Logout no invalidó el acceso.");
  } catch (error) {
    if (!(
      error instanceof ApiError &&
      ["not_authenticated", "session_expired"].includes(error.code)
    ))
      throw error;
  }
  console.log(
    `${checks} comprobaciones HTTP del cliente real pasaron; cuenta sintética conservada, sin mostrar credenciales ni enlaces.`,
  );
} finally {
  if (signedIn) await client.logout().catch(() => {});
  client.clear();
  cookies.clear();
}
