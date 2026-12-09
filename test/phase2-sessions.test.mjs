import test from "node:test";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "../src/kernel/sessions.mjs";

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "agentry-session-store-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("session index survives a normal restart", () => {
  const root = mkdtempSync(join(tmpdir(), "agentry-session-restart-"));
  try {
    const first = new SessionStore({ root });
    first.create({ id: "persisted-session", env: { MODE: "test" } });
    const second = new SessionStore({ root });
    assert.equal(second.get("persisted-session").env.MODE, "test");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("corrupt session index fails closed instead of silently resetting", (t) => {
  const root = tempRoot(t);
  const dir = join(root, "sessions");
  mkdirSync(dir, { recursive: true });
  const index = join(dir, "index.json");
  writeFileSync(index, '{"partial":', "utf8");

  assert.throws(
    () => new SessionStore({ root }),
    error => error.code === "SESSION_STORE_CORRUPT"
      && error.message.includes("index.json"),
  );
  assert.equal(readFileSync(index, "utf8"), '{"partial":');
});

test("session index persistence uses atomic temporary replacement", (t) => {
  const root = tempRoot(t);
  const store = new SessionStore({ root });
  store.create({ id: "atomic-session" });

  const index = join(root, "sessions", "index.json");
  assert.equal(JSON.parse(readFileSync(index, "utf8"))["atomic-session"].id, "atomic-session");
  assert.deepEqual(readdirSync(join(root, "sessions")), ["index.json"]);
});


test("sessions with the same id are partitioned by tenant", (t) => {
  const root = tempRoot(t);
  const store = new SessionStore({ root });
  const tenantA = store.forTenant("tenant-a");
  const tenantB = store.forTenant("tenant-b");
  const a = tenantA.create({ id: "shared-name" }).session;
  const b = tenantB.create({ id: "shared-name" }).session;
  assert.notEqual(a.root, b.root);
  assert.equal(tenantA.get("shared-name").tenant_id, "tenant-a");
  assert.equal(tenantB.get("shared-name").tenant_id, "tenant-b");
  assert.equal(store.get("shared-name"), null);
  assert.equal(tenantA.list().length, 1);
  assert.equal(tenantB.list().length, 1);
});


test("session reaper protects live process sessions and archives expired workspaces", (t) => {
  const root = tempRoot(t);
  const store = new SessionStore({ root });
  const live = store.create({ id: "live-session", tenant_id: "tenant-a" }).session;
  const expired = store.create({ id: "expired-session", tenant_id: "tenant-b" }).session;
  const now = Date.now() + 10 * 24 * 60 * 60 * 1000;
  const protectedIds = new Set(["live-session"]);
  const reaped = store.reap({ now, maxAgeMs: 1, idleMs: 1, protectedSessionIds: protectedIds });
  assert.equal(store.get("live-session", "tenant-a") !== null, true);
  assert.equal(store.get("expired-session", "tenant-b"), null);
  assert.equal(reaped.some(item => item.id === "expired-session"), true);
  assert.equal(reaped.some(item => item.id === "live-session"), false);
  assert.equal(existsSync(live.root), true);
  assert.equal(existsSync(expired.root), false);
  assert.equal(store.cleanupTrash({ now: now + 8 * 24 * 60 * 60 * 1000, retentionMs: 7 * 24 * 60 * 60 * 1000 }).removed, 1);
});


test("process ownership is isolated even when two tenants use the same session id", async (t) => {
  const { ProcStore } = await import("../src/kernel/procs.mjs");
  const root = tempRoot(t);
  const sessions = new SessionStore({ root });
  const tenantA = sessions.forTenant("tenant-a");
  const tenantB = sessions.forTenant("tenant-b");
  tenantA.create({ id: "same-session" });
  tenantB.create({ id: "same-session" });
  const processes = new ProcStore();
  const a = processes.start(tenantA, {
    session: "same-session",
    cmd: process.execPath,
    args: ["-e", "setInterval(() => {}, 1000)"],
  });
  const b = processes.start(tenantB, {
    session: "same-session",
    cmd: process.execPath,
    args: ["-e", "setInterval(() => {}, 1000)"],
  });
  try {
    assert.equal(processes.list(tenantA, { session: "same-session" }).processes.length, 1);
    assert.equal(processes.list(tenantB, { session: "same-session" }).processes.length, 1);
    assert.throws(
      () => processes.status(tenantB, { session: "same-session", proc_id: a.proc_id }),
      error => error.code === "NOT_FOUND"
    );
    assert.throws(
      () => processes.stop(tenantA, { session: "same-session", proc_id: b.proc_id }),
      error => error.code === "NOT_FOUND"
    );
  } finally {
    processes.stop(tenantA, { session: "same-session", proc_id: a.proc_id });
    processes.stop(tenantB, { session: "same-session", proc_id: b.proc_id });
    await new Promise(resolve => setTimeout(resolve, 100));
  }
});


test("session index preserves concurrent creates from separate processes", async t => {
  const root = tempRoot(t);
  const moduleUrl = pathToFileURL(join(process.cwd(), "src/kernel/sessions.mjs")).href;
  const childCode = `
    const { SessionStore } = await import(${JSON.stringify(moduleUrl)});
    const sessions = new SessionStore({ root: process.env.TEST_SESSION_ROOT }).forTenant("tenant-a");
    for (let i = 0; i < 50; i++) {
      const id = process.env.TEST_PREFIX + "-" + i;
      const result = sessions.create({ id });
      if (!result.created) throw new Error("unexpected duplicate session id: " + id);
    }
  `;
  const runChild = prefix => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", childCode], {
      env: { ...process.env, TEST_SESSION_ROOT: root, TEST_PREFIX: prefix },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(new Error(stderr || "session writer failed: " + code)));
  });
  await Promise.all([runChild("worker-a"), runChild("worker-b")]);
  const store = new SessionStore({ root });
  const sessions = store.list("tenant-a");
  const ids = new Set(sessions.map(session => session.id));
  const missing = [];
  for (const prefix of ["worker-a", "worker-b"]) {
    for (let i = 0; i < 50; i++) {
      const id = prefix + "-" + i;
      if (!ids.has(id)) missing.push(id);
    }
  }
  assert.equal(sessions.length, 100, "expected 100 sessions; found " + sessions.length + "; missing: " + missing.join(", "));
});


test("SessionStore rejects a symlinked index instead of reading external state", t => {
  const root = tempRoot(t);
  const outside = join(root, "outside-index.json");
  const indexDir = join(root, "sessions");
  mkdirSync(indexDir, { recursive: true });
  writeFileSync(outside, JSON.stringify([]));
  symlinkSync(outside, join(indexDir, "index.json"));
  assert.throws(() => new SessionStore({ root }), error => error.code === "SESSION_STORE_CORRUPT");
});


// The session index test above proves that successful writes can disappear.
// Isolate the lock primitive by checking whether two processes can be inside
// the same critical section at once.
test("file lock excludes concurrent critical sections across processes", async t => {
  const root = tempRoot(t);
  const target = join(root, "lock-target");
  const markers = join(root, "active");
  mkdirSync(markers, { recursive: true });
  const lockUrl = pathToFileURL(join(process.cwd(), "src/storage/file_lock.mjs")).href;
  const childCode = `
    const { withFileLockSync } = await import(${JSON.stringify(lockUrl)});
    const { openSync, closeSync, unlinkSync, readdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    const target = process.env.TEST_LOCK_TARGET;
    const markers = process.env.TEST_LOCK_MARKERS;
    const marker = join(markers, "active-" + process.pid);
    for (let i = 0; i < 50; i++) {
      withFileLockSync(target, () => {
        const fd = openSync(marker, "wx", 0o600);
        closeSync(fd);
        try {
          const active = readdirSync(markers).filter(name => name.startsWith("active-"));
          if (active.length > 1) {
            throw new Error("overlapping lock holders: " + active.join(", "));
          }
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        } finally {
          unlinkSync(marker);
        }
      });
    }
  `;
  const runChild = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", childCode], {
      env: { ...process.env, TEST_LOCK_TARGET: target, TEST_LOCK_MARKERS: markers },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(new Error(stderr || "lock probe failed: " + code)));
  });
  await Promise.all([runChild(), runChild()]);
});


test("restart ignores an orphaned temporary index left by a crash before rename", t => {
  const root = tempRoot(t);
  const first = new SessionStore({ root });
  first.create({ id: "committed-before-crash" });
  const index = join(root, "sessions", "index.json");
  const original = readFileSync(index, "utf8");
  writeFileSync(index + ".tmp-crashed-writer", '{"partial":', "utf8");
  const restarted = new SessionStore({ root });
  assert.equal(restarted.get("committed-before-crash")?.id, "committed-before-crash");
  assert.equal(readFileSync(index, "utf8"), original);
});
