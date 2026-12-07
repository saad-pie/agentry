import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../src/events.mjs";

test("event log all() reports malformed records with line information", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-event-corrupt-"));
  const file = join(dir, "events.jsonl");
  try {
    writeFileSync(file, JSON.stringify({ kind: "good", at: 1 }) + "\n{broken}\n");
    const log = new EventLog({ dir });
    assert.throws(
      () => log.all(),
      error => error.code === "EVENT_LOG_CORRUPT" && error.file === file && error.line === 2
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("event log recent() does not silently discard malformed complete tail records", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-event-tail-corrupt-"));
  const file = join(dir, "events.jsonl");
  try {
    writeFileSync(file, JSON.stringify({ kind: "good", at: 1 }) + "\n{broken}\n");
    const log = new EventLog({ dir });
    assert.throws(() => log.recent(10), error => error.code === "EVENT_LOG_CORRUPT");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
