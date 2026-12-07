import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../src/events.mjs";

test("event rotation archives old records and retains the requested live tail", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-event-rotate-"));
  try {
    const log = new EventLog({ dir });
    log.emit("first", { sequence: 1 });
    log.emit("second", { sequence: 2 });
    const result = log.rotate({ thresholdMb: 0, keepLines: 1, keepArchives: 2 });
    assert.equal(result.rotated, true);
    assert.equal(result.before_lines, 2);
    assert.equal(result.archived_lines, 1);
    assert.deepEqual(log.all().map(event => event.kind), ["second"]);
    const archive = readdirSync(dir).find(name => name.endsWith(".archive.jsonl"));
    assert.ok(archive);
    assert.equal(JSON.parse(readFileSync(join(dir, archive), "utf8").trim()).kind, "first");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
