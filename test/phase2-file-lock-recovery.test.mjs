import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, utimesSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withFileLockSync, acquireFileLockSync } from "../src/storage/file_lock.mjs";

function withTempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "agentry-file-lock-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("stale lock from a dead process is reclaimed", t => {
  const root = withTempRoot(t);
  const target = join(root, "resource");
  const lockPath = target + ".lock";
  mkdirSync(lockPath);
  writeFileSync(join(lockPath, "owner.json"), JSON.stringify({
    pid: 2147483647,
    at: Date.now() - 10_000,
    token: "abandoned-owner",
  }));

  let entered = false;
  withFileLockSync(target, () => { entered = true; }, {
    timeoutMs: 500,
    staleMs: 1,
  });

  assert.equal(entered, true);
  assert.equal(existsSync(lockPath), false);
});

test("an old lock owned by a live process is not reclaimed", t => {
  const root = withTempRoot(t);
  const target = join(root, "resource");
  const lockPath = target + ".lock";
  mkdirSync(lockPath);
  writeFileSync(join(lockPath, "owner.json"), JSON.stringify({
    pid: process.pid,
    at: Date.now() - 10_000,
    token: "live-owner",
  }));

  assert.throws(
    () => withFileLockSync(target, () => assert.fail("lock must not be entered"), {
      timeoutMs: 100,
      staleMs: 1,
    }),
    error => error.code === "LOCK_TIMEOUT",
  );
  assert.equal(existsSync(lockPath), true);
});


test("ownerless lock directories left by a crash are reclaimed after the stale interval", t => {
  const root = withTempRoot(t);
  const target = join(root, "resource");
  const lockPath = target + ".lock";
  mkdirSync(lockPath);
  const old = new Date(Date.now() - 10_000);
  utimesSync(lockPath, old, old);
  let entered = false;
  withFileLockSync(target, () => { entered = true; }, { timeoutMs: 500, staleMs: 1 });
  assert.equal(entered, true);
  assert.equal(existsSync(lockPath), false);
});

test("a reused PID does not keep an abandoned lock alive", t => {
  const root = withTempRoot(t);
  const target = join(root, "resource");
  const lockPath = target + ".lock";
  mkdirSync(lockPath);
  try { readFileSync(`/proc/${process.pid}/stat`, "utf8"); }
  catch { t.skip("Linux process start-time metadata is unavailable"); return; }
  writeFileSync(join(lockPath, "owner.json"), JSON.stringify({
    pid: process.pid,
    process_start: "not-the-current-process-start",
    at: Date.now() - 10_000,
    token: "reused-pid-owner",
  }));
  let entered = false;
  withFileLockSync(target, () => { entered = true; }, { timeoutMs: 500, staleMs: 1 });
  assert.equal(entered, true);
  assert.equal(existsSync(lockPath), false);
});


test("an acquired file lock can be held across asynchronous work and released explicitly", t => {
  const root = withTempRoot(t);
  const target = join(root, "async-resource");
  const release = acquireFileLockSync(target, { timeoutMs: 500 });
  try {
    assert.throws(
      () => withFileLockSync(target, () => assert.fail("lock must remain held"), { timeoutMs: 100 }),
      error => error.code === "LOCK_TIMEOUT",
    );
  } finally {
    release();
  }
  let entered = false;
  withFileLockSync(target, () => { entered = true; });
  assert.equal(entered, true);
});


test("a crashed stale-lock reaper claim is reclaimed safely", t => {
  const root = withTempRoot(t);
  const target = join(root, "resource");
  const lockPath = target + ".lock";
  const reaperPath = lockPath + ".reaper";
  mkdirSync(lockPath);
  mkdirSync(reaperPath);
  const old = new Date(Date.now() - 10_000);
  utimesSync(lockPath, old, old);
  utimesSync(reaperPath, old, old);
  writeFileSync(join(lockPath, "owner.json"), JSON.stringify({
    pid: 2147483647,
    at: Date.now() - 10_000,
    token: "abandoned-main-lock",
  }));
  let entered = false;
  withFileLockSync(target, () => { entered = true; }, { timeoutMs: 500, staleMs: 1 });
  assert.equal(entered, true);
  assert.equal(existsSync(lockPath), false);
  assert.equal(existsSync(reaperPath), false);
});
