import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "../src/kernel/sessions.mjs";
import { ProcStore } from "../src/kernel/procs.mjs";
import { ShellStore } from "../src/kernel/shell.mjs";

test("persistent kernel processes are isolated by tenant and user", async t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-kernel-proc-principal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessions = new SessionStore({ root });
  const alice = sessions.forPrincipal({ tenant_id: "tenant-a", user_id: "alice" });
  const bob = sessions.forPrincipal({ tenant_id: "tenant-a", user_id: "bob" });
  alice.create({ id: "default" });
  bob.create({ id: "default" });
  const procs = new ProcStore();
  const created = procs.start(alice, {
    session: "default",
    cmd: process.execPath,
    args: ["-e", "setTimeout(() => {}, 5000)"],
  });
  t.after(() => { try { procs.stop(alice, { session: "default", proc_id: created.proc_id }); } catch {} });
  assert.equal(alice.list().length, 1);
  assert.equal(bob.list().length, 0);
  assert.throws(
    () => procs.status(bob, { session: "default", proc_id: created.proc_id }),
    error => error.code === "NOT_FOUND"
  );
  assert.throws(
    () => procs.logs(bob, { session: "default", proc_id: created.proc_id }),
    error => error.code === "NOT_FOUND"
  );
  assert.throws(
    () => procs.stop(bob, { session: "default", proc_id: created.proc_id }),
    error => error.code === "NOT_FOUND"
  );
  assert.equal(procs.status(alice, { session: "default", proc_id: created.proc_id }).proc_id, created.proc_id);
});

test("shell processes are isolated by tenant and user", async t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-kernel-shell-principal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessions = new SessionStore({ root });
  const alice = sessions.forPrincipal({ tenant_id: "tenant-a", user_id: "alice" });
  const bob = sessions.forPrincipal({ tenant_id: "tenant-a", user_id: "bob" });
  alice.create({ id: "default" });
  bob.create({ id: "default" });
  const shell = new ShellStore();
  const created = shell.spawn(alice, {
    session: "default",
    cmd: process.execPath,
    args: ["-e", "setTimeout(() => {}, 5000)"],
  });
  t.after(() => { try { shell.kill(alice, { session: "default", pid: created.pid }); } catch {} });
  assert.equal(alice.list().length, 1);
  assert.throws(
    () => shell.read(bob, { session: "default", pid: created.pid }),
    error => error.code === "NOT_FOUND"
  );
  assert.throws(
    () => shell.kill(bob, { session: "default", pid: created.pid }),
    error => error.code === "NOT_FOUND"
  );
  assert.equal(shell.list(alice, { session: "default" }).processes.length, 1);
  assert.equal(shell.list(bob, { session: "default" }).processes.length, 0);
});
