import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sandboxTestRoot = mkdtempSync(join(tmpdir(), "agentry-fake-bwrap-"));
const fakeBwrap = join(sandboxTestRoot, "bwrap");
writeFileSync(fakeBwrap, "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo fake-bwrap-test; exit 0; fi\nwhile [ \"$1\" != \"--\" ]; do shift; done\nshift\nexec \"$@\"\n", { mode: 0o700 });
chmodSync(fakeBwrap, 0o700);
process.env.AGENTRY_BWRAP_PATH = fakeBwrap;
test.after(() => rmSync(sandboxTestRoot, { recursive: true, force: true }));
import { SessionStore } from "../src/kernel/sessions.mjs";
import { ProcStore } from "../src/kernel/procs.mjs";
import { ShellStore } from "../src/kernel/shell.mjs";

test("active processes protect only the owning user's same-named session from reaping", t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-kernel-reap-principal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessions = new SessionStore({ root });
  const alice = sessions.forPrincipal({ tenant_id: "tenant-a", user_id: "alice" });
  const bob = sessions.forPrincipal({ tenant_id: "tenant-a", user_id: "bob" });
  alice.create({ id: "shared-name" });
  bob.create({ id: "shared-name" });
  const procs = new ProcStore();
  const created = procs.start(alice, {
    session: "shared-name",
    cmd: process.execPath,
    args: ["-e", "setTimeout(() => {}, 5000)"],
  });
  t.after(() => { try { procs.stop(alice, { session: "shared-name", proc_id: created.proc_id }); } catch {} });
  const protectedSessionKeys = procs.activeSessionIds();
  const reaped = sessions.reap({
    protectedSessionKeys,
    now: Date.now() + 10 * 24 * 60 * 60 * 1000,
    maxAgeMs: 1,
    idleMs: 1,
  });
  assert.equal(alice.get("shared-name") !== null, true);
  assert.equal(bob.get("shared-name"), null);
  assert.equal(reaped.length, 1);
});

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
  assert.equal(procs.list(alice, { session: "default" }).processes.length, 1);
  assert.equal(procs.list(bob, { session: "default" }).processes.length, 0);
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

test("kernel process stores terminate owned process trees during graceful shutdown", async t => {
  const root = mkdtempSync(join(tmpdir(), "agentry-kernel-shutdown-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessions = new SessionStore({ root });
  const owner = sessions.forPrincipal({ tenant_id: "tenant-a", user_id: "owner" });
  owner.create({ id: "default" });
  const shell = new ShellStore();
  const shellProc = shell.spawn(owner, {
    session: "default",
    cmd: process.execPath,
    args: ["-e", "setTimeout(() => {}, 30000)"],
    timeout_ms: 30000,
  });
  const procs = new ProcStore();
  const longProc = procs.start(owner, {
    session: "default",
    cmd: process.execPath,
    args: ["-e", "setTimeout(() => {}, 30000)"],
  });
  const [shellResult, procResult] = await Promise.all([
    shell.shutdown({ graceMs: 100 }),
    procs.shutdown({ graceMs: 100 }),
  ]);
  assert.equal(shellResult.remaining, 0);
  assert.equal(procResult.remaining, 0);
  assert.equal(shell.read(owner, { session: "default", pid: shellProc.pid }).done, true);
  assert.ok(["exited", "errored"].includes(procs.status(owner, { session: "default", proc_id: longProc.proc_id }).state));
});

test("member kernel authorization requires both tenant and user identity", async () => {
  const { canPrincipalUseKernel } = await import("../src/kernel/authorization.mjs");
  const base = { roles: ["member"], capability_id: "cap.root", allowed_services: ["cap.root"] };
  assert.equal(canPrincipalUseKernel({ ...base, tenant_id: "tenant-a", user_id: "alice" }), true);
  assert.equal(canPrincipalUseKernel({ ...base, tenant_id: "tenant-a" }), false);
  assert.equal(canPrincipalUseKernel({ ...base, user_id: "alice" }), false);
});
