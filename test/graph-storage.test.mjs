import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, symlinkSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CapabilityGraph } from "../src/graph.mjs";

function graphFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "agentry-graph-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("capability updates are serialized and preserve the latest cross-instance fields", t => {
  const dir = graphFixture(t);
  const first = new CapabilityGraph({ dir });
  const second = new CapabilityGraph({ dir });
  first.putCapability({ id: "cap.one", kind: "tool", first_field: true });
  assert.equal(first.getCapability("cap.one").version, 1);
  second.putCapability({ id: "cap.one", second_field: true });
  const updated = first.putCapability({ id: "cap.one", third_field: true });
  assert.equal(updated.version, 3);
  assert.equal(updated.first_field, true);
  assert.equal(updated.second_field, true);
  assert.equal(updated.third_field, true);
});

test("capability compaction is locked, atomic, and retains last versions", t => {
  const dir = graphFixture(t);
  const graph = new CapabilityGraph({ dir });
  graph.putCapability({ id: "cap.one", kind: "tool", value: 1 });
  graph.putCapability({ id: "cap.two", kind: "tool", value: 2 });
  graph.putCapability({ id: "cap.one", value: 3 });
  const result = graph.compact({ thresholdMb: 0, keepArchives: 1 });
  assert.equal(result.compacted, true);
  assert.equal(result.before_lines, 3);
  assert.equal(result.after_lines, 2);
  assert.equal(graph.getCapability("cap.one").value, 3);
  assert.equal(graph.getCapability("cap.one").version, 2);
  assert.equal(existsSync(join(dir, result.archive)), true);
});

test("capability graph append refuses symlink ledgers without modifying the target", t => {
  const dir = graphFixture(t);
  const outside = join(dir, "..", "agentry-graph-outside-" + Date.now());
  const ledger = join(dir, "capabilities.jsonl");
  writeFileSync(outside, "preserve-this\n");
  symlinkSync(outside, ledger);
  const graph = new CapabilityGraph({ dir });
  assert.throws(
    () => graph.putCapability({ id: "cap.attack", kind: "tool" }),
    error => error.code === "STORAGE_PATH_INVALID"
  );
  assert.equal(readFileSync(outside, "utf8"), "preserve-this\n");
  rmSync(outside, { force: true });
});
