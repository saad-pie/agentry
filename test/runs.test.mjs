import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, link, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordRun, readRuns, findRuns } from "../src/graph/runs.mjs";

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

test("run ledger appends are serialized, durable, and private", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentry-runs-concurrent-"));
  try {
    for (let index = 0; index < 40; index++) {
      recordRun({ dir }, { capability_id: "cap." + index, ok: index % 2 === 0 });
    }
    const records = readRuns({ dir });
    assert.equal(records.length, 40);
    assert.equal(new Set(records.map(record => record.id)).size, 40);
    const mode = (await stat(join(dir, "runs.jsonl"))).mode & 0o777;
    assert.equal(mode, 0o600);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("run ledger refuses a symlink target instead of writing outside the graph", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentry-runs-symlink-"));
  const outside = join(dir, "outside.jsonl");
  const target = join(dir, "runs.jsonl");
  try {
    await writeFile(outside, "sentinel\\n", { mode: 0o600 });
    await symlink(outside, target);
    assert.throws(
      () => recordRun({ dir }, { capability_id: "cap.symlink", ok: true }),
      error => error.code === "STORAGE_PATH_INVALID"
    );
    assert.equal(await readFile(outside, "utf8"), "sentinel\\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("run queries can be scoped to a tenant and user", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentry-runs-scope-"));
  try {
    recordRun({ dir }, { capability_id: "shared.cap", tenant: "tenant-a", user_id: "alice", ok: true });
    recordRun({ dir }, { capability_id: "shared.cap", tenant: "tenant-a", user_id: "bob", ok: true });
    recordRun({ dir }, { capability_id: "shared.cap", tenant: "tenant-b", user_id: "alice", ok: true });
    const rows = findRuns({ dir }, { capability_id: "shared.cap", tenant: "tenant-a", user_id: "alice" });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].user_id, "alice");
    assert.equal(rows[0].tenant, "tenant-a");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("run ledger refuses hardlinked targets", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentry-runs-hardlink-"));
  const outside = join(dir, "outside.jsonl");
  const target = join(dir, "runs.jsonl");
  try {
    await writeFile(outside, "sentinel\\n", { mode: 0o600 });
    await link(outside, target);
    assert.throws(
      () => recordRun({ dir }, { capability_id: "cap.hardlink", ok: true }),
      error => error.code === "STORAGE_PATH_INVALID"
    );
    assert.equal(await readFile(outside, "utf8"), "sentinel\\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
