import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withFileLockSync } from "../src/storage/file_lock.mjs";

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
