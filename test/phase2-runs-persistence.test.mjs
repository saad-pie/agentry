import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CapabilityGraph } from "../src/graph.mjs";
import { recordRun, readRuns } from "../src/graph/runs.mjs";

test("run records preserve tenant and principal audit metadata", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-runs-"));
  try {
    const graph = new CapabilityGraph({ dir });
    const run = recordRun(graph, {
      capability_id: "cap",
      tenant: "tenant-a",
      user_id: "user-a",
      request_id: "request-a",
      roles: ["member"],
      ok: true,
      ms: 10,
    });
    assert.equal(run.tenant, "tenant-a");
    assert.equal(run.user_id, "user-a");
    assert.equal(run.request_id, "request-a");
    assert.deepEqual(readRuns(graph)[0].roles, ["member"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("run reader fails closed on malformed JSONL instead of silently skipping it", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-runs-corrupt-"));
  try {
    const graph = new CapabilityGraph({ dir });
    writeFileSync(join(dir, "runs.jsonl"), '{"capability_id":"ok"}\n{broken}\n');
    assert.throws(() => readRuns(graph), error => error.code === "RUNS_CORRUPT" && error.line === 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
