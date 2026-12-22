import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, appendFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordRun, readRuns } from "../src/graph/runs.mjs";

test("readRuns logs malformed lines with file and line number while retaining valid rows", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentry-runs-"));
  const originalError = console.error;
  const messages = [];
  try {
    recordRun({ dir }, { capability_id: "test.capability", ok: true });
    await appendFile(join(dir, "runs.jsonl"), "{bad json}\n");
    console.error = (...args) => messages.push(args.join(" "));
    const rows = readRuns({ dir });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].capability_id, "test.capability");
    assert.equal(messages.length, 1);
    assert.match(messages[0], /runs\.jsonl at line 2/);
  } finally {
    console.error = originalError;
    await rm(dir, { recursive: true, force: true });
  }
});
