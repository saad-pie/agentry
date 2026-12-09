import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CapabilityGraph } from "../src/graph.mjs";
import { recordRun, readRuns } from "../src/graph/runs.mjs";

test("run-log maintenance truncates oversized valid logs without losing the newest window", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-runs-rotate-"));
  const file = join(dir, "runs.jsonl");
  try {
    const filler = "x".repeat(1800);
    const rows = Array.from({ length: 5001 }, (_, index) => JSON.stringify({
      id: "fixture-" + index, capability_id: "cap", ok: true, ms: 1, at: index, filler,
    }));
    writeFileSync(file, rows.join("\n") + "\n");
    assert.ok(statSync(file).size > 8 * 1024 * 1024);
    const graph = new CapabilityGraph({ dir });
    const recorded = recordRun(graph, { capability_id: "cap", ok: true, ms: 2 });
    assert.equal(recorded.maintenance_error, undefined);
    const remaining = readRuns(graph);
    assert.ok(remaining.length > 0 && remaining.length <= 5000);
    assert.equal(remaining.at(-1).id, recorded.id);
    assert.ok(statSync(file).size < 8 * 1024 * 1024);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("run records redact bearer tokens and common key assignments from error messages", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-runs-redact-"));
  try {
    const graph = new CapabilityGraph({ dir });
    const secret = "run-secret-token-value";
    recordRun(graph, {
      capability_id: "cap",
      ok: false,
      error_message: "Authorization: Bearer " + secret + " api_key=" + secret,
    });
    const [stored] = readRuns(graph);
    assert.equal(stored.error_message.includes(secret), false);
    assert.ok(stored.error_message.includes("[REDACTED]"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
