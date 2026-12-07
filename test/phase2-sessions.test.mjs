import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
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
