import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore, sessionTempRootPath } from "../src/kernel/sessions.mjs";

test("kernel sessions are partitioned by both tenant and Firebase user principal", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-kernel-principal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new SessionStore({ root });
  const alice = store.forPrincipal({ tenant_id: "tenant-a", user_id: "alice" });
  const bob = store.forPrincipal({ tenant_id: "tenant-a", user_id: "bob" });
  const otherTenant = store.forPrincipal({ tenant_id: "tenant-b", user_id: "alice" });

  const aliceSession = alice.create({ id: "default" }).session;
  const bobSession = bob.create({ id: "default" }).session;
  const otherSession = otherTenant.create({ id: "default" }).session;

  assert.notEqual(aliceSession.root, bobSession.root);
  assert.notEqual(aliceSession.root, otherSession.root);
  assert.equal(alice.get("default").user_id, "alice");
  assert.equal(bob.get("default").user_id, "bob");
  assert.equal(alice.list().length, 1);
  assert.equal(bob.list().length, 1);
  assert.equal(store.forPrincipal({ tenant_id: "tenant-a", user_id: "mallory" }).get("default"), null);
  assert.throws(() => store.forPrincipal({ tenant_id: "tenant-a" }), /tenant_id and user_id/);
});

test("principal-scoped kernel session paths cannot be resolved through another user's store", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-kernel-principal-path-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new SessionStore({ root });
  const alice = store.forPrincipal({ tenant_id: "tenant-a", user_id: "alice" });
  const bob = store.forPrincipal({ tenant_id: "tenant-a", user_id: "bob" });
  const session = alice.create({ id: "private" }).session;
  assert.equal(alice.resolvePath("private", "secret.txt"), join(session.root, "secret.txt"));
  assert.throws(() => bob.resolvePath("private", "secret.txt"), error => error.code === "NOT_FOUND");
});

test("reaping a session removes its private shared temporary directory", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-kernel-temp-reap-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new SessionStore({ root });
  const scoped = store.forPrincipal({ tenant_id: "tenant-a", user_id: "alice" });
  const session = scoped.create({ id: "temp-session" }).session;
  const tempRoot = sessionTempRootPath(session.root);
  mkdirSync(tempRoot, { mode: 0o700 });
  writeFileSync(join(tempRoot, "scratch.txt"), "temporary");

  assert.equal(existsSync(tempRoot), true);
  const reaped = store.reap({ maxAgeMs: 0, idleMs: 0, now: Date.now() + 10 });
  assert.equal(reaped.some(item => item.id === "temp-session" && item.user_id === "alice"), true);
  assert.equal(existsSync(tempRoot), false);
  assert.equal(scoped.get("temp-session"), null);
});
