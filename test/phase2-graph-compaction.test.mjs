import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CapabilityGraph } from "../src/graph.mjs";

test("graph compaction returns accurate counts after atomic replacement", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-graph-compact-"));
  const file = join(dir, "capabilities.jsonl");
  const original = [
    { id: "a", kind: "tool", version: 1 },
    { id: "b", kind: "tool", version: 1 },
    { id: "a", kind: "tool", version: 2 },
  ].map(row => JSON.stringify(row)).join("\n") + "\n";
  try {
    writeFileSync(file, original);
    const graph = new CapabilityGraph({ dir });
    const result = graph.compact({ thresholdMb: 0, keepArchives: 2 });
    assert.equal(result.compacted, true);
    assert.equal(result.before_lines, 3);
    assert.equal(result.after_lines, 2);
    assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 2);
    const archive = readdirSync(dir).find(name => name.startsWith("capabilities.pre-compact-"));
    assert.ok(archive);
    assert.equal(readFileSync(join(dir, archive), "utf8"), original);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
