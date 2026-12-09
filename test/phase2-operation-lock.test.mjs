import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireOperationLock } from "../src/operation_lock.mjs";

test("operation locks serialize matching keys and release for the next operation", t => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-operation-lock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const release = acquireOperationLock({ dir, namespace: "adopt", key: "capability-a" });
  assert.equal(typeof release, "function");
  assert.equal(acquireOperationLock({ dir, namespace: "adopt", key: "capability-a" }), null);

  const differentKey = acquireOperationLock({ dir, namespace: "adopt", key: "capability-b" });
  assert.equal(typeof differentKey, "function");

  release();
  const afterRelease = acquireOperationLock({ dir, namespace: "adopt", key: "capability-a" });
  assert.equal(typeof afterRelease, "function");

  differentKey();
  afterRelease();
});
