// Offline source assertions; never invokes Docker or reads .env/secret files.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "../..");
const yaml = require(path.join(root, "frontend/node_modules/js-yaml"));
const tags = ["!override", "!reset"].flatMap((tag) =>
    ["sequence", "mapping", "scalar"].map(
        (kind) => new yaml.Type(tag, { kind, construct: (x) => x }),
    ),
);
function read(name) {
    return yaml.load(fs.readFileSync(path.join(root, name), "utf8"), {
        schema: yaml.DEFAULT_SCHEMA.extend(tags),
    });
}
const base = read("compose.yaml").services;
const acceptance = read("compose.acceptance.yaml").services;
const gmail = read("compose.mail-private.yaml").services;
const worker = base["platform-worker"];
assert.equal(worker.extends.service, "backend");
assert.deepEqual(worker.command, [
    "python",
    "manage.py",
    "platform_worker",
    "--poll-seconds",
    "1",
]);
assert.equal(worker.build, "null"); // !reset scalar; Compose removes inherited build.
assert.deepEqual(worker.secrets, []);
assert.deepEqual(worker.networks, ["local"]);
assert.equal(worker.ports, undefined);
assert.equal(worker.environment.ACCESS_MAIL_MODE, "capture");
assert.equal(worker.environment.ACCESS_MAIL_WORKER, "false");
assert.equal(worker.environment.ACCESS_GMAIL_SENDER, "");
assert.equal(worker.environment.GMAIL_APP_PASSWORD_FILE, undefined);
assert.deepEqual(worker.healthcheck.test, [
    "CMD",
    "python",
    "manage.py",
    "worker_heartbeat",
    "--role",
    "jobs",
    "--json",
]);
assert.equal(worker.healthcheck.interval, "15s");
assert.equal(worker.healthcheck.start_period, "60s");
assert.equal(base.backend.depends_on["platform-worker"], undefined);
assert.deepEqual(Object.keys(worker.depends_on).sort(), ["postgres", "redis"]);
assert.equal(gmail["platform-worker"], undefined);
const privateMount = acceptance["platform-worker"].volumes.find(
    (x) => typeof x === "object",
);
assert.match(privateMount.source, /MAESTRAS_PRIVATE_ACCEPTANCE_PATH/);
assert.doesNotMatch(privateMount.source, /PRIVATE_DEMO_PATH/);
assert.equal(privateMount.target, "/var/lib/tfm/maestras");
assert.equal(
    acceptance["platform-worker"].environment.ACCESS_MAIL_MODE,
    "capture",
);
assert.deepEqual(base["mail-worker"].healthcheck.test, [
    "CMD",
    "python",
    "manage.py",
    "worker_heartbeat",
    "--role",
    "mail",
    "--json",
]);
assert(
    base.backend.healthcheck.test.some((x) =>
        String(x).includes("http://localhost:8000/ready"),
    ),
);
assert.equal(acceptance.backend.environment.NOTIFICATIONS_SSE_ENABLED, "true");
assert.equal(acceptance.backend.environment.METADATA_CACHE_ENABLED, "false");
const api = base.backend.environment;
assert.equal(
    api.GUNICORN_CMD_ARGS,
    "--worker-class gthread --workers 2 --threads 8",
);
assert.equal(
    api.NOTIFICATIONS_SSE_ENABLED,
    "${NOTIFICATIONS_SSE_ENABLED:-false}",
);
assert.equal(api.NOTIFICATIONS_SSE_PROCESS_LIMIT, "2");
assert.equal(api.NOTIFICATIONS_SSE_GLOBAL_LIMIT, "4");
assert(8 - Number(api.NOTIFICATIONS_SSE_PROCESS_LIMIT) >= 6);
assert.equal(base.local, undefined);
assert.equal(read("compose.yaml").networks.local.internal, true);
const example = fs.readFileSync(path.join(root, ".env.example"), "utf8");
for (const [name, value] of Object.entries({
    OPS_WORKER_STALE_SECONDS: "60",
    OPS_BACKLOG_SECONDS: "60",
    OPS_RECENT_FAILURE_SECONDS: "900",
    OPS_DISK_MIN_FREE_BYTES: "0",
    OPS_MEMORY_MAX_PERCENT: "0",
})) {
    assert.equal(api[name], "${" + name + ":-" + value + "}");
    assert(example.includes(name + "=" + value));
}
console.log(
    JSON.stringify({
        status: "passed",
        scope: "platform-worker, SSE and operational-threshold Compose source",
        docker_calls: 0,
        sse_enabled: false,
        per_process_http_threads_reserved: 6,
    }),
);
