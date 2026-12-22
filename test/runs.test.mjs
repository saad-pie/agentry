import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordRun } from "../src/graph/runs.mjs";

test("recordRun persists a normalized run record", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentry-runs-"));
  try {
    const record = recordRun({ dir }, {
      capability_id: "test.capability",
      ok: true,
      ms: 12,
      tenant: "tenant-a",
    });
    const lines = (await readFile(join(dir, "runs.jsonl"), "utf8")).trim().split("\n");
    assert.equal(lines.length, 1);
    assert.deepEqual(JSON.parse(lines[0]), record);
    assert.equal(record.capability_id, "test.capability");
    assert.equal(record.tenant, "tenant-a");
    assert.equal(record.ok, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("recordRun propagates persistence failures to its caller", () => {
  assert.throws(
    () => recordRun({ dir: join(tmpdir(), "agentry-missing-parent", "child") }, {
      capability_id: "test.capability",
      ok: true,
    }),
    error => error.code === "ENOENT"
  );
});

test("recordRun ignores records without a capability id", () => {
  assert.equal(recordRun({ dir: tmpdir() }, { ok: true }), null);
});
