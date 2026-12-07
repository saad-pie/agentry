import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from "node:fs";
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
