import test from "node:test";
import assert from "node:assert/strict";
import { buildChildEnv, buildSessionChildEnv } from "../src/kernel/child_env.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "../src/kernel/sessions.mjs";
import { nodeRun } from "../src/kernel/languages/node.mjs";

test("child environment does not inherit arbitrary host secrets", () => {
  const env = buildChildEnv({
    hostEnv: {
      PATH: "/safe/bin",
      HOME: "/safe/home",
      API_TOKEN: "host-secret",
      FIREBASE_PRIVATE_KEY: "host-private-key",
      NODE_OPTIONS: "--require /tmp/inject.js",
    },
  });

  assert.equal(env.PATH, "/safe/bin");
  assert.equal(env.HOME, "/safe/home");
  assert.equal(env.API_TOKEN, undefined);
  assert.equal(env.FIREBASE_PRIVATE_KEY, undefined);
  assert.equal(env.NODE_OPTIONS, undefined);
});

test("child environment accepts explicitly scoped session and task variables", () => {
  const env = buildChildEnv({
    hostEnv: { PATH: "/safe/bin", API_TOKEN: "host-secret" },
    sessionEnv: { SESSION_CONFIG: "session-value" },
    explicitEnv: { TASK_FLAG: true, API_TOKEN: "task-scoped-value" },
  });

  assert.equal(env.PATH, "/safe/bin");
  assert.equal(env.SESSION_CONFIG, "session-value");
  assert.equal(env.TASK_FLAG, "true");
  assert.equal(env.API_TOKEN, "task-scoped-value");
});

test("dangerous runtime injection variables remain blocked in every layer", () => {
  const env = buildChildEnv({
    hostEnv: { PATH: "/safe/bin", LD_PRELOAD: "host.so" },
    sessionEnv: { NODE_OPTIONS: "--inspect", PYTHONPATH: "/tmp/evil" },
    explicitEnv: { BASH_ENV: "/tmp/evil.sh", RUBYOPT: "-r/tmp/evil" },
  });

  for (const key of ["LD_PRELOAD", "NODE_OPTIONS", "PYTHONPATH", "BASH_ENV", "RUBYOPT"]) {
    assert.equal(env[key], undefined, key);
  }
});


test("blocked environment variable names are matched case-insensitively", () => {
  const env = buildChildEnv({
    hostEnv: { PATH: "/safe/bin", node_options: "--require /tmp/inject.js" },
    sessionEnv: { pythonpath: "/tmp/evil" },
    explicitEnv: { bash_env: "/tmp/evil.sh" },
  });
  assert.equal(env.node_options, undefined);
  assert.equal(env.pythonpath, undefined);
  assert.equal(env.bash_env, undefined);
});

test("Node language runner cannot see host secrets or NODE_OPTIONS", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "agentry-node-env-"));
  const oldSecret = process.env.AGENTRY_TEST_SECRET;
  const oldNodeOptions = process.env.NODE_OPTIONS;
  process.env.AGENTRY_TEST_SECRET = "host-secret-value";
  process.env.NODE_OPTIONS = "--require /tmp/agentry-must-not-load.js";
  t.after(() => {
    if (oldSecret === undefined) delete process.env.AGENTRY_TEST_SECRET;
    else process.env.AGENTRY_TEST_SECRET = oldSecret;
    if (oldNodeOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = oldNodeOptions;
    rmSync(root, { recursive: true, force: true });
  });
  const store = new SessionStore({ root });
  const scoped = store.forTenant("test-tenant");
  scoped.create({ id: "runner-session", env: { SESSION_FLAG: "session-value" } });
  const result = await nodeRun(scoped, {
    session: "runner-session",
    code: 'console.log(JSON.stringify({ host: process.env.AGENTRY_TEST_SECRET || null, session: process.env.SESSION_FLAG || null, task: process.env.TASK_FLAG || null, nodeOptions: process.env.NODE_OPTIONS || null }));',
    env: { TASK_FLAG: "task-value" },
    timeout_ms: 5000,
  });
  assert.equal(result.exit_code, 0, result.stderr);
  const output = JSON.parse(result.stdout.trim());
  assert.deepEqual(output, { host: null, session: "session-value", task: "task-value", nodeOptions: null });
});


test("session child environment redirects home and temp paths into the tenant workspace", () => {
  const env = buildSessionChildEnv({
    hostEnv: { PATH: "/safe/bin", HOME: "/host/home", TMPDIR: "/host/tmp" },
    sessionEnv: { CUSTOM: "yes" },
    sessionRoot: "/tenant/work/session",
  });
  assert.equal(env.HOME, "/tenant/work/session");
  assert.equal(env.USERPROFILE, "/tenant/work/session");
  assert.equal(env.TMPDIR, "/tenant/work/session/.tmp");
  assert.equal(env.TMP, "/tenant/work/session/.tmp");
  assert.equal(env.TEMP, "/tenant/work/session/.tmp");
  assert.equal(env.CUSTOM, "yes");
});


test("session child environment isolates package and toolchain caches", () => {
  const env = buildSessionChildEnv({
    hostEnv: { PATH: "/safe/bin", HOME: "/host/home" },
    sessionRoot: "/tenant/work/session",
  });
  assert.equal(env.NPM_CONFIG_CACHE, "/tenant/work/session/.cache/npm");
  assert.equal(env.PIP_CACHE_DIR, "/tenant/work/session/.cache/pip");
  assert.equal(env.CARGO_HOME, "/tenant/work/session/.cargo");
  assert.equal(env.RUSTUP_HOME, "/tenant/work/session/.rustup");
  assert.equal(env.GOPATH, "/tenant/work/session/.go");
  assert.equal(env.GRADLE_USER_HOME, "/tenant/work/session/.gradle");
  assert.equal(env.NUGET_PACKAGES, "/tenant/work/session/.nuget/packages");
});
