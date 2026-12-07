import test from "node:test";
import assert from "node:assert/strict";
import { buildChildEnv } from "../src/kernel/child_env.mjs";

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
