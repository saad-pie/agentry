import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CapabilityGraph } from "../src/graph.mjs";
import { atomicWriteFile } from "../src/storage/atomic_write.mjs";

function makeGraph(t, atomicWrite) {
  const dir = mkdtempSync(join(tmpdir(), "agentry-graph-crash-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, graph: new CapabilityGraph({ dir, atomicWrite }) };
}

test("failed graph compaction replacement preserves original log and recovery archive", t => {
  const { dir, graph } = makeGraph(t, () => {
    const error = new Error("injected pre-replacement failure");
    error.code = "INJECTED_WRITE_FAILURE";
    throw error;
  });
  graph.putCapability({ id: "a", kind: "tool", version: 1 });
  graph.putCapability({ id: "b", kind: "tool", version: 1 });
  graph.putCapability({ id: "a", kind: "tool", version: 2 });
  const file = join(dir, "capabilities.jsonl");
  const original = readFileSync(file, "utf8");

  assert.throws(() => graph.compact({ thresholdMb: 0, keepArchives: 2 }), /injected pre-replacement failure/);
  assert.equal(readFileSync(file, "utf8"), original);
  const archives = readdirSync(dir).filter(name => name.startsWith("capabilities.pre-compact-"));
  assert.equal(archives.length, 1);
  assert.equal(readFileSync(join(dir, archives[0]), "utf8"), original);

  const recovered = new CapabilityGraph({ dir });
  assert.equal(recovered.getCapability("a").version, 2);
  assert.equal(recovered.getCapability("b").version, 1);
});

test("uncertain post-replacement compaction failure recovers the compacted graph and original archive", t => {
  const { dir, graph } = makeGraph(t, (path, payload) => {
    atomicWriteFile(path, payload);
    const error = new Error("injected post-replacement durability uncertainty");
    error.code = "ATOMIC_WRITE_DURABILITY_UNCONFIRMED";
    throw error;
  });
  graph.putCapability({ id: "a", kind: "tool", version: 1 });
  graph.putCapability({ id: "b", kind: "tool", version: 1 });
  graph.putCapability({ id: "a", kind: "tool", version: 2 });
  const file = join(dir, "capabilities.jsonl");
  const original = readFileSync(file, "utf8");

  assert.throws(() => graph.compact({ thresholdMb: 0, keepArchives: 2 }), /durability uncertainty/);
  assert.notEqual(readFileSync(file, "utf8"), original);
  const archives = readdirSync(dir).filter(name => name.startsWith("capabilities.pre-compact-"));
  assert.equal(archives.length, 1);
  assert.equal(readFileSync(join(dir, archives[0]), "utf8"), original);

  const recovered = new CapabilityGraph({ dir });
  assert.equal(recovered.getCapability("a").version, 2);
  assert.equal(recovered.getCapability("b").version, 1);
  assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 2);
});
