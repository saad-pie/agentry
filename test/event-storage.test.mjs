import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, symlinkSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../src/events.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "agentry-events-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("event log serializes appends across instances and reads consistent records", t => {
  const dir = fixture(t);
  const first = new EventLog({ dir });
  const second = new EventLog({ dir });
  first.emit("one", { value: 1 });
  second.emit("two", { value: 2 });
  assert.deepEqual(first.all().map(event => event.kind), ["one", "two"]);
  assert.deepEqual(second.recent(2).map(event => event.kind), ["one", "two"]);
});

test("event rotation archives old records and atomically retains the requested tail", t => {
  const dir = fixture(t);
  const log = new EventLog({ dir });
  log.emit("one");
  log.emit("two");
  log.emit("three");
  const result = log.rotate({ thresholdMb: 0, keepLines: 2, keepArchives: 1 });
  assert.equal(result.rotated, true);
  assert.equal(result.archived_lines, 1);
  assert.equal(result.after_lines, 2);
  assert.deepEqual(log.all().map(event => event.kind), ["two", "three"]);
  assert.equal(existsSync(join(dir, result.archive)), true);
});

test("event log refuses symlink ledger writes", t => {
  const dir = fixture(t);
  const outside = join(dir, "..", "agentry-events-outside-" + Date.now());
  writeFileSync(outside, "keep-this\n");
  symlinkSync(outside, join(dir, "events.jsonl"));
  const log = new EventLog({ dir });
  assert.throws(() => log.emit("attack"), error => error.code === "STORAGE_PATH_INVALID");
  assert.equal(readFileSync(outside, "utf8"), "keep-this\n");
  rmSync(outside, { force: true });
});
