import { spawn } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, utimesSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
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


test("a live reaper claim is never stolen while another process examines a stale lock", t => {
  const root = withTempRoot(t);
  const target = join(root, "resource");
  const lockPath = target + ".lock";
  const reaperPath = lockPath + ".reaper";
  mkdirSync(lockPath);
  mkdirSync(reaperPath);
  writeFileSync(join(lockPath, "owner.json"), JSON.stringify({
    pid: 2147483647, at: Date.now() - 10_000, token: "dead-main-owner",
  }));
  writeFileSync(join(reaperPath, "owner.json"), JSON.stringify({
    pid: process.pid, at: Date.now() - 10_000, token: "live-reaper-owner",
  }));
  const old = new Date(Date.now() - 10_000);
  utimesSync(lockPath, old, old);
  utimesSync(reaperPath, old, old);

  assert.throws(
    () => withFileLockSync(target, () => assert.fail("stale lock must remain protected by the live reaper"), {
      timeoutMs: 100, staleMs: 1,
    }),
    error => error.code === "LOCK_TIMEOUT",
  );
  assert.equal(existsSync(lockPath), true);
  assert.equal(existsSync(reaperPath), true);
  assert.equal(JSON.parse(readFileSync(join(reaperPath, "owner.json"), "utf8")).token, "live-reaper-owner");
});

test("concurrent processes reclaim one abandoned lock without overlapping critical sections", async t => {
  const root = withTempRoot(t);
  const target = join(root, "resource");
  const lockPath = target + ".lock";
  mkdirSync(lockPath);
  writeFileSync(join(lockPath, "owner.json"), JSON.stringify({
    pid: 2147483647, at: Date.now() - 10_000, token: "abandoned-owner",
  }));
  const output = join(root, "intervals.jsonl");
  const moduleUrl = pathToFileURL(join(process.cwd(), "src/storage/file_lock.mjs")).href;
  const childCode = `
    const { withFileLockSync } = await import(${JSON.stringify(moduleUrl)});
    const { appendFileSync } = await import("node:fs");
    const start = Date.now();
    withFileLockSync(process.env.TEST_LOCK_TARGET, () => {
      const entered = Date.now();
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120);
      const ended = Date.now();
      appendFileSync(process.env.TEST_LOCK_OUTPUT, JSON.stringify({ start, entered, ended }) + "\\n");
    }, { timeoutMs: 3000, staleMs: 1 });
  `;
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", childCode], {
      env: { ...process.env, TEST_LOCK_TARGET: target, TEST_LOCK_OUTPUT: output },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(new Error(stderr || "lock contender failed: " + code)));
  });
  await Promise.all([run(), run()]);
  const intervals = readFileSync(output, "utf8").trim().split("\\n").map(line => JSON.parse(line));
  assert.equal(intervals.length, 2);
  intervals.sort((a, b) => a.entered - b.entered);
  assert.ok(intervals[0].ended <= intervals[1].entered, "critical sections must not overlap");
  assert.equal(existsSync(lockPath), false);
});


test("a stale release callback cannot delete a replacement lock owner", t => {
  const root = withTempRoot(t);
  const target = join(root, "resource");
  const lockPath = target + ".lock";
  const release = acquireFileLockSync(target, { timeoutMs: 500 });
  const ownerPath = join(lockPath, "owner.json");
  const replacement = { pid: process.pid, at: Date.now(), token: "replacement-owner" };
  writeFileSync(ownerPath, JSON.stringify(replacement));
  release();
  assert.equal(existsSync(lockPath), true);
  assert.deepEqual(JSON.parse(readFileSync(ownerPath, "utf8")), replacement);
});
