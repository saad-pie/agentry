import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireOperationLock } from "../src/operation_lock.mjs";
import { invoke } from "../src/invoke.mjs";
import { CapabilityGraph } from "../src/graph.mjs";
import { Runtime } from "../src/runtime.mjs";

function tempDir() {
  return mkdtempSync(join(tmpdir(), "agentry-phase1-"));
}

test("operation lock is exclusive and releases only its own token", () => {
  const dir = tempDir();
  try {
    const release = acquireOperationLock({ dir, namespace: "adopt", key: "proposal-1" });
    assert.equal(typeof release, "function");
    assert.equal(acquireOperationLock({ dir, namespace: "adopt", key: "proposal-1" }), null);
    assert.equal(typeof acquireOperationLock({ dir, namespace: "adopt", key: "proposal-2" }), "function");
    release();
    assert.equal(typeof acquireOperationLock({ dir, namespace: "adopt", key: "proposal-1" }), "function");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("invoke refuses to dispatch a quarantined trial capability", async () => {
  const events = [];
  const deps = {
    graph: { getCapability: () => ({ id: "trial-cap", trial: true, invoked_via: "test.invoker" }) },
    events: { emit: (kind, fields) => events.push({ kind, fields }) },
    config: {},
  };
  const result = await invoke(deps, "trial-cap", {});
  assert.equal(result.ok, false);
  assert.ok(events.some(event => event.kind === "invoke.trial_quarantined"));
});

test("promotion backstop requires the configured successful-run threshold", async () => {
  const dir = tempDir();
  try {
    const graph = new CapabilityGraph({ dir });
    graph.putCapability({ id: "cap-under-test", kind: "tool", tier: "ephemeral", first_succeeded_at: Date.now() });
    const runsPath = join(dir, "runs.jsonl");
    const run = n => JSON.stringify({ id: "run-" + n, capability_id: "cap-under-test", ok: true, at: Date.now(), ms: 1 });
    writeFileSync(runsPath, [run(1), run(2)].join("\n") + "\n");

    const emitted = [];
    const runtime = Object.create(Runtime.prototype);
    runtime.config = { promotion: { enabled: true, intervalMs: 1000, minSuccessfulRuns: 3, maxPerTick: 2, maxAttempts: 3, staleLockMs: 600000 } };
    runtime.graph = graph;
    runtime.events = { emit: (kind, fields) => emitted.push({ kind, fields }) };
    runtime.lastPromotionTickAt = 0;
    let calls = 0;
    runtime.invoke = async () => { calls++; return { ok: true, output: { promoted: true } }; };

    const before = await runtime._maybePromoteTick(Date.now());
    assert.equal(before.attempted, undefined);
    assert.equal(calls, 0);

    writeFileSync(runsPath, [run(1), run(2), run(3)].join("\n") + "\n");
    runtime.lastPromotionTickAt = 0;
    const after = await runtime._maybePromoteTick(Date.now());
    assert.equal(after.attempted, 1);
    assert.equal(calls, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runtime tick reaches the promotion pass without blocking an empty watcher batch", async () => {
  const emitted = [];
  const runtime = Object.create(Runtime.prototype);
  runtime.tickCount = 0;
  runtime.config = { runtime: { watchMaxConcurrent: 2 }, promotion: { enabled: false } };
  runtime.graph = { invalidateCache() {}, capabilities: () => new Map() };
  runtime.events = { emit: (kind, fields) => emitted.push({ kind, fields }) };
  runtime.lastPromotionTickAt = 0;
  await runtime._tick();
  assert.ok(emitted.some(event => event.kind === "runtime.tick"));
});
