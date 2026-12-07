import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CapabilityGraph } from "../src/graph.mjs";

test("graph replay fails closed with file and line details on malformed JSONL", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-graph-corrupt-"));
  const file = join(dir, "capabilities.jsonl");
  try {
    writeFileSync(file, JSON.stringify({ id: "good", kind: "tool" }) + "\n{not-json}\n");
    const graph = new CapabilityGraph({ dir });
    assert.throws(
      () => graph.capabilities(),
      error => error.code === "GRAPH_CORRUPT" && error.file === file && error.line === 2
    );
    assert.match(readFileSync(file, "utf8"), /not-json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("graph compaction refuses malformed records without rewriting the source", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-graph-compact-corrupt-"));
  const file = join(dir, "capabilities.jsonl");
  try {
    writeFileSync(file, JSON.stringify({ id: "good", kind: "tool" }) + "\n{bad}\n");
    const graph = new CapabilityGraph({ dir });
    assert.throws(() => graph.compact({ thresholdMb: 0 }), error => error.code === "GRAPH_CORRUPT");
    assert.match(readFileSync(file, "utf8"), /{bad}/);
    assert.ok(readdirSync(dir).some(name => name.startsWith("capabilities.pre-compact-")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
